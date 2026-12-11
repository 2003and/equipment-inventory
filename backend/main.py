import io
import json
import logging
import math
import os
from pathlib import Path
from typing import Annotated, Literal
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen
from uuid import uuid4

import psycopg
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image
from psycopg import errors, sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, ValidationError

app = FastAPI(title="Equipment Inventory")
photos_dir = Path(os.environ.get("PHOTO_DIR", "/data/photos"))
logger = logging.getLogger(__name__)
max_photo_size = 10 * 1024 * 1024
photo_metadata = "id, original_filename, mime_type, size_bytes"
list_fields = {"locations": "name", "employees": "display_name"}
image_types = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp", "GIF": "image/gif"}

equipment_select = """
    SELECT e.*, l.name AS location, p.display_name AS employee,
        (SELECT id FROM equipment_photos WHERE equipment_id = e.id ORDER BY id LIMIT 1) AS photo_id
    FROM equipment e
    LEFT JOIN locations l ON l.id = e.location_id
    LEFT JOIN employees p ON p.id = e.employee_id
"""


class EquipmentInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    part_number: str | None = Field(default=None, max_length=200)
    location_id: int | None = Field(default=None, gt=0)
    employee_id: int | None = Field(default=None, gt=0)
    condition: Literal["working", "broken"]


class ListInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200)


def connect():
    return psycopg.connect(row_factory=dict_row)


def required(row, message="Equipment not found."):
    if row is None:
        raise HTTPException(404, message)
    return row


@app.exception_handler(errors.ForeignKeyViolation)
def foreign_key_error(_request: Request, _error):
    return JSONResponse(status_code=409, content={"detail": "A selected location or employee is no longer available."})


@app.exception_handler(errors.UniqueViolation)
def unique_error(_request: Request, _error):
    return JSONResponse(status_code=409, content={"detail": "This name is already in use."})


def history(conn, item_id, event_type, details):
    conn.execute(
        "INSERT INTO equipment_history (equipment_id, event_type, details) VALUES (%s, %s, %s)",
        (item_id, event_type, Jsonb(details)),
    )


def item(conn, item_id):
    return required(conn.execute(equipment_select + " WHERE e.id = %s", (item_id,)).fetchone())


def lock_item(conn, item_id):
    required(conn.execute("SELECT id FROM equipment WHERE id = %s FOR UPDATE", (item_id,)).fetchone())


def read_photos(files):
    if len(files) > 10:
        raise HTTPException(400, "Upload up to 10 photos at a time.")
    validated = []
    for upload in files:
        data = upload.file.read(max_photo_size + 1)
        if len(data) > max_photo_size:
            raise HTTPException(413, "Each photo must be 10 MiB or smaller.")
        try:
            with Image.open(io.BytesIO(data), formats=list(image_types)) as preview:
                mime_type = image_types[preview.format]
                preview.verify()
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
            raise HTTPException(400, "Choose valid JPEG, PNG, WebP or GIF photos.") from error
        filename = (upload.filename or "Photo").replace("\\", "/").rsplit("/", 1)[-1][:255]
        validated.append((filename or "Photo", mime_type, data))
    return validated


def remove_files(paths):
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            logger.exception("Could not remove photo file %s", path)


def save_photos(conn, item_id, photos, written):
    if photos:
        photos_dir.mkdir(parents=True, exist_ok=True)
    saved = []
    for filename, mime_type, data in photos:
        key = uuid4()
        path = photos_dir / str(key)
        with path.open("xb") as file:
            written.append(path)
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        photo = conn.execute(
            "INSERT INTO equipment_photos (equipment_id, storage_key, original_filename, mime_type, size_bytes)"
            f" VALUES (%s, %s, %s, %s, %s) RETURNING {photo_metadata}",
            (item_id, key, filename, mime_type, len(data)),
        ).fetchone()
        history(conn, item_id, "photo_added", photo)
        saved.append(photo)
    return saved


@app.get("/api/dashboard")
def dashboard():
    with connect() as conn:
        return conn.execute("""
            SELECT count(*) AS total,
                   count(*) FILTER (WHERE condition = 'working') AS working,
                   count(*) FILTER (WHERE condition = 'broken') AS broken
            FROM equipment
        """).fetchone()


def open_meteo_json(url, params):
    try:
        with urlopen(f"{url}?{urlencode(params)}", timeout=5) as response:
            data = json.load(response)
    except (OSError, ValueError) as error:
        timed_out = isinstance(error, TimeoutError) or (
            isinstance(error, URLError) and isinstance(error.reason, TimeoutError)
        )
        if timed_out:
            raise HTTPException(504, "The weather service timed out. Try again.") from error
        raise HTTPException(502, "The weather service is temporarily unavailable.") from error
    if not isinstance(data, dict):
        raise HTTPException(502, "The weather service returned an invalid response.")
    return data


@app.get("/api/weather")
def weather(
    city: Annotated[str, Query(min_length=2, max_length=200)],
    country_code: Annotated[str, Query(alias="countryCode", pattern=r"^[A-Za-z]{2}$")],
):
    city = city.strip()
    if len(city) < 2:
        raise HTTPException(422, "Enter a city name with at least two characters.")
    country_code = country_code.upper()
    places = open_meteo_json("https://geocoding-api.open-meteo.com/v1/search", {
        "name": city,
        "countryCode": country_code,
        "count": 1,
        "language": "en",
    })
    try:
        matches = places.get("results", [])
        if matches == []:
            raise HTTPException(404, "No matching city found. Check the city and country code.")
        place = matches[0]
        latitude, longitude = place["latitude"], place["longitude"]
        location = f"{place['name']}, {place.get('country') or country_code}"
    except (KeyError, TypeError) as error:
        raise HTTPException(502, "The weather service returned an invalid location.") from error

    forecast = open_meteo_json("https://api.open-meteo.com/v1/forecast", {
        "latitude": latitude,
        "longitude": longitude,
        "current": "temperature_2m",
        "temperature_unit": "celsius",
    })
    try:
        temperature = forecast["current"]["temperature_2m"]
        if type(temperature) not in (int, float) or not math.isfinite(temperature):
            raise ValueError("Invalid temperature")
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(502, "Current temperature is unavailable. Try again.") from error
    return {"location": location, "temperature": temperature, "unit": "°C"}


@app.get("/api/equipment")
def inventory(
    q: str = "",
    location_id: int | None = None,
    employee_id: int | None = None,
    condition: Literal["working", "broken"] | None = None,
    has_photos: bool | None = None,
):
    filters, values = [], []
    if q.strip():
        filters.append("(strpos(lower(e.name), lower(%s)) > 0 OR strpos(lower(e.part_number), lower(%s)) > 0)")
        values.extend([q.strip(), q.strip()])
    for column, value in (("location_id", location_id), ("employee_id", employee_id), ("condition", condition)):
        if value is not None:
            filters.append(f"e.{column} = %s")
            values.append(value)
    if has_photos is not None:
        filters.append("EXISTS (SELECT 1 FROM equipment_photos WHERE equipment_id = e.id) = %s")
        values.append(has_photos)
    where = " WHERE " + " AND ".join(filters) if filters else ""
    with connect() as conn:
        return conn.execute(equipment_select + where + " ORDER BY lower(e.name), e.id", values).fetchall()


@app.post("/api/equipment", status_code=201)
def create_equipment(data: Annotated[str, Form()], photos: Annotated[list[UploadFile] | None, File()] = None):
    try:
        fields = EquipmentInput.model_validate_json(data)
    except ValidationError as error:
        raise HTTPException(422, error.errors(include_context=False, include_input=False, include_url=False)) from error
    uploads = read_photos(photos or [])
    written = []
    try:
        with connect() as conn:
            item_id = conn.execute("""
                INSERT INTO equipment (name, part_number, location_id, employee_id, condition)
                VALUES (%s, %s, %s, %s, %s) RETURNING id
            """, (fields.name, fields.part_number or None, fields.location_id, fields.employee_id, fields.condition)).fetchone()["id"]
            added = item(conn, item_id)
            history(conn, item_id, "bought", {key: value for key, value in added.items() if key != "photo_id"})
            save_photos(conn, item_id, uploads, written)
    except Exception:
        remove_files(written)
        raise
    return {"id": item_id}


@app.get("/api/equipment/{item_id}")
def equipment_detail(item_id: int):
    with connect() as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        result = item(conn, item_id)
        result["photos"] = conn.execute(
            f"SELECT {photo_metadata} FROM equipment_photos WHERE equipment_id = %s ORDER BY id", (item_id,)
        ).fetchall()
        result["history"] = conn.execute(
            """SELECT id, occurred_at, event_type, details FROM equipment_history
               WHERE equipment_id = %s ORDER BY occurred_at DESC, id DESC""", (item_id,)
        ).fetchall()
        return result


@app.put("/api/equipment/{item_id}")
def update_equipment(item_id: int, fields: EquipmentInput):
    with connect() as conn:
        lock_item(conn, item_id)
        before = item(conn, item_id)
        conn.execute("""
            UPDATE equipment SET name = %s, part_number = %s, location_id = %s, employee_id = %s, condition = %s
            WHERE id = %s
        """, (fields.name, fields.part_number or None, fields.location_id, fields.employee_id, fields.condition, item_id))
        after = item(conn, item_id)
        changes = {
            key: {"from": before[key], "to": after[key]}
            for key in ("name", "part_number") if before[key] != after[key]
        }
        if changes:
            history(conn, item_id, "details_changed", changes)
        if before["location_id"] != after["location_id"]:
            history(conn, item_id, "moved", {
                "location": {side: {"id": row["location_id"], "name": row["location"]} for side, row in (("from", before), ("to", after))}
            })
        if before["employee_id"] != after["employee_id"]:
            history(conn, item_id, "assigned" if after["employee_id"] else "unassigned", {
                "employee": {side: {"id": row["employee_id"], "name": row["employee"]} for side, row in (("from", before), ("to", after))}
            })
        if before["condition"] != after["condition"]:
            history(conn, item_id, "fixed" if after["condition"] == "working" else "broken", {
                "condition": {"from": before["condition"], "to": after["condition"]}
            })
    return after


@app.delete("/api/equipment/{item_id}", status_code=204)
def delete_equipment(item_id: int):
    with connect() as conn:
        lock_item(conn, item_id)
        keys = conn.execute("SELECT storage_key FROM equipment_photos WHERE equipment_id = %s", (item_id,)).fetchall()
        conn.execute("DELETE FROM equipment WHERE id = %s", (item_id,))
    remove_files(photos_dir / str(row["storage_key"]) for row in keys)


@app.post("/api/equipment/{item_id}/photos", status_code=201)
def upload_photos(item_id: int, photos: Annotated[list[UploadFile], File()]):
    uploads = read_photos(photos)
    written = []
    try:
        with connect() as conn:
            lock_item(conn, item_id)
            saved = save_photos(conn, item_id, uploads, written)
    except Exception:
        remove_files(written)
        raise
    return saved


@app.get("/api/photos/{photo_id}")
def get_photo(photo_id: int):
    with connect() as conn:
        photo = required(conn.execute(
            "SELECT storage_key, mime_type FROM equipment_photos WHERE id = %s FOR SHARE", (photo_id,)
        ).fetchone(), "Photo not found.")
        try:
            data = (photos_dir / str(photo["storage_key"])).read_bytes()
        except FileNotFoundError as error:
            raise HTTPException(404, "Photo file not found.") from error
    return Response(data, media_type=photo["mime_type"], headers={"X-Content-Type-Options": "nosniff"})


@app.delete("/api/equipment/{item_id}/photos/{photo_id}", status_code=204)
def delete_photo(item_id: int, photo_id: int):
    with connect() as conn:
        lock_item(conn, item_id)
        photo = required(conn.execute(
            f"DELETE FROM equipment_photos WHERE equipment_id = %s AND id = %s RETURNING storage_key, {photo_metadata}",
            (item_id, photo_id),
        ).fetchone(), "Photo not found.")
        key = photo.pop("storage_key")
        history(conn, item_id, "photo_deleted", photo)
    remove_files([photos_dir / str(key)])


ListType = Literal["locations", "employees"]


@app.get("/api/lists/{kind}")
def get_list(kind: ListType):
    field = sql.Identifier(list_fields[kind])
    column = sql.Identifier("location_id" if kind == "locations" else "employee_id")
    with connect() as conn:
        return conn.execute(sql.SQL("""
            SELECT l.id, l.{field} AS name,
                (SELECT count(*) FROM equipment e WHERE e.{column} = l.id) AS equipment_count
            FROM {table} l ORDER BY lower(l.{field}), l.id
        """).format(field=field, column=column, table=sql.Identifier(kind))).fetchall()


@app.post("/api/lists/{kind}", status_code=201)
def add_list_entry(kind: ListType, fields: ListInput):
    with connect() as conn:
        return conn.execute(sql.SQL("INSERT INTO {} ({}) VALUES (%s) RETURNING id").format(
            sql.Identifier(kind), sql.Identifier(list_fields[kind]),
        ), (fields.name,)).fetchone()


@app.put("/api/lists/{kind}/{entry_id}")
def rename_list_entry(kind: ListType, entry_id: int, fields: ListInput):
    table, field = sql.Identifier(kind), sql.Identifier(list_fields[kind])
    column = sql.Identifier("location_id" if kind == "locations" else "employee_id")
    label = "location" if kind == "locations" else "employee"
    with connect() as conn:
        previous = required(conn.execute(
            sql.SQL("SELECT {} AS name FROM {} WHERE id = %s FOR NO KEY UPDATE").format(field, table),
            (entry_id,),
        ).fetchone(), "List entry not found.")
        conn.execute(sql.SQL("UPDATE {} SET {} = %s WHERE id = %s").format(table, field), (fields.name, entry_id))
        if previous["name"] != fields.name:
            conn.execute(sql.SQL("""
                INSERT INTO equipment_history (equipment_id, event_type, details)
                SELECT id, 'details_changed', %s FROM equipment WHERE {} = %s
            """).format(column), (Jsonb({label: {"from": previous["name"], "to": fields.name}}), entry_id))
    return {"id": entry_id}


@app.delete("/api/lists/{kind}/{entry_id}", status_code=204)
def delete_list_entry(kind: ListType, entry_id: int):
    table = sql.Identifier(kind)
    column = sql.Identifier("location_id" if kind == "locations" else "employee_id")
    with connect() as conn:
        required(conn.execute(sql.SQL("SELECT id FROM {} WHERE id = %s FOR UPDATE").format(table), (entry_id,)).fetchone(),
                 "List entry not found.")
        used_by = conn.execute(sql.SQL("""
            SELECT id, name, part_number FROM equipment WHERE {} = %s ORDER BY lower(name), id
        """).format(column), (entry_id,)).fetchall()
        if used_by:
            raise HTTPException(409, {"message": "This entry is still in use.", "equipment": used_by})
        conn.execute(sql.SQL("DELETE FROM {} WHERE id = %s").format(table), (entry_id,))
