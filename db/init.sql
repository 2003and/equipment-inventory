BEGIN;

CREATE TABLE locations (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL CHECK (btrim(name) <> '')
);

CREATE UNIQUE INDEX locations_unique_name ON locations (lower(name));

CREATE TABLE employees (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    display_name text NOT NULL CHECK (btrim(display_name) <> '')
);

CREATE TABLE equipment (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL CHECK (btrim(name) <> ''),
    part_number text,
    location_id integer REFERENCES locations(id) ON DELETE RESTRICT,
    employee_id integer REFERENCES employees(id) ON DELETE RESTRICT,
    condition text NOT NULL CHECK (condition IN ('working', 'broken'))
);

CREATE TABLE equipment_photos (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    equipment_id integer NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
    storage_key uuid NOT NULL UNIQUE,
    original_filename text NOT NULL,
    mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
    size_bytes integer NOT NULL CHECK (size_bytes > 0)
);

CREATE TABLE equipment_history (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    equipment_id integer NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    event_type text NOT NULL CHECK (event_type IN (
        'bought', 'moved', 'assigned', 'unassigned', 'broken', 'fixed',
        'details_changed', 'photo_added', 'photo_deleted'
    )),
    details jsonb NOT NULL
);

CREATE INDEX equipment_location ON equipment (location_id);
CREATE INDEX equipment_employee ON equipment (employee_id);
CREATE INDEX equipment_condition ON equipment (condition);
CREATE INDEX photos_equipment ON equipment_photos (equipment_id, id);
CREATE INDEX history_equipment ON equipment_history (equipment_id, occurred_at DESC, id DESC);

COMMIT;
