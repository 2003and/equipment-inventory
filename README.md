# Equipment Inventory

A local-network inventory for individually tracked equipment. The dashboard shows total, working, and broken equipment. The inventory supports search and filters for location, employee, condition, and photo presence. Each item has its own photo gallery and history.

## Run locally

Install Docker with the Compose plugin. From this directory, run:

```sh
docker compose up --build -d
docker compose ps
```

Open `http://localhost:8080` on the host or `http://HOST_LAN_IP:8080` from another computer on your trusted network. The app has no sign-in. Only the web service publishes a host port. To change it, set `APP_PORT` in a `.env` file next to the Compose file. You can also set `DB_PASSWORD` there before the first start.

PostgreSQL runs `db/init.sql` when the database volume is first created. Compose keeps the database and uploaded photos in separate named volumes. Back up both volumes. Use `docker compose down` to stop the stack while retaining its data.

## Use the inventory

- Add reusable locations and employees under **Lists**. Duplicate employee names are supported, and the item form shows IDs to distinguish them.
- Add equipment with optional photos. Use JPEG, PNG, WebP, or GIF files up to 10 MiB each, with up to 10 files per upload.
- Open an item to edit it, manage photos, or see its history. History records item changes, photo changes, and renames of assigned locations or employees.
- Deleting an item permanently removes its history and photos. Deleting a location or employee still in use shows links to the affected items. Update those items before trying again.

## Project files

- `docker-compose.yaml` runs the web server, Python API, and PostgreSQL.
- `db/init.sql` defines the tables, constraints, and indexes.
- `backend/` contains the FastAPI application. API documentation is available inside the backend container at `/docs`.
- `frontend/` contains the React application and the Nginx configuration.
