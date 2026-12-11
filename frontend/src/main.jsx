import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

async function api(path, options = {}) {
  const request = { ...options };
  if (request.body && !(request.body instanceof FormData)) {
    request.headers = { "Content-Type": "application/json" };
    request.body = JSON.stringify(request.body);
  }

  const response = await fetch("/api" + path, request);
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.detail;
    const message = Array.isArray(detail) ? detail.map((entry) => entry.msg).join(" ") : detail?.message ?? detail;
    throw Object.assign(new Error(message || `Request failed (${response.status}).`), { detail });
  }
  return data;
}

function useData(load, key) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true });
    load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ data }); },
      (error) => { if (!controller.signal.aborted) setState({ error }); },
    );
    return () => controller.abort();
  }, [key]);
  return state;
}

function ErrorMessage({ error }) {
  return error ? <p className="alert" role="alert">{error.message}</p> : null;
}

function DataState({ state, children }) {
  if (state.loading) return <p role="status">Загрузка…</p>;
  if (state.error) return <ErrorMessage error={state.error} />;
  return children(state.data);
}

function Heading({ title, children }) {
  return <div className="heading"><h1>{title}</h1>{children}</div>;
}

function Badge({ condition }) {
  return <span className={`badge ${condition}`}>{condition === "working" ? "Рабочее" : "Нерабочее"}</span>;
}

const equipmentPath = (id) => `/equipment/${id}`;
const photoPath = (id) => `/api/photos/${id}`;
const dash = "—";


function WeatherReading() {
  const state = useData((signal) => fetchWeather(signal));
  return <DataState state={state}>{({ location, temperature, unit }) => (
    <p role="status">{location} · <strong>{temperature} {unit}</strong></p>
  )}</DataState>;
}

async function fetchWeather(signal) {
  return api("/weather", { signal });
}

function WeatherCard() {

  const [request, setRequest] = useState(null);
  const state = useData(
    (signal) =>
    fetchWeather(signal)
  )
  return <section className="panel section" aria-labelledby="outdoor-temperature">
  <DataState state={state}>
        {({temperature, feels_like, unit }) => (
          <p><strong>Температура в Ростове-на-Дону: {temperature} {unit} ; Ощущается как: {feels_like} {unit}</strong></p>
        )}
      </DataState>
  </section>;
}

function Dashboard() {
  const state = useData((signal) => api("/dashboard", { signal }), "dashboard");
  return <>
    <Heading title="Главная"><a className="button primary" href="/equipment/new">Добавить оборудование</a></Heading>
    <DataState state={state}>{(counts) => <div className="stats">
      {[["total", "Всего оборудования"], ["working", "Рабочего оборудования"], ["broken", "Нерабочего оборудования"]].map(([key, label]) =>
        <a className={`stat ${key}`} key={key} href={key === "total" ? "/equipment" : `/equipment?condition=${key}`}>
          <span>{label}</span><strong>{counts[key].toLocaleString()}</strong><span className="stat-arrow" aria-hidden="true">↗</span>
        </a>
      )}
    </div>}</DataState>
    <WeatherCard />
  </>;
}

function ListOptions({ entries }) {
  return entries.map((entry) => <option value={entry.id} key={entry.id}>
    {entry.name}{entries.some((other) => other.id !== entry.id && other.name === entry.name) ? ` (#${entry.id})` : ""}
  </option>);
}

function loadLists(signal) {
  return Promise.all(["locations", "employees"].map((kind) => api(`/lists/${kind}`, { signal })));
}

function Inventory() {
  const lists = useData(loadLists, "lists");
  const [filters, setFilters] = useState(() => Object.fromEntries(new URLSearchParams(location.search)));
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
  const results = useData((signal) => api(`/equipment?${query}`, { signal }), query);

  function changeFilters(next) {
    setFilters(next);
    const search = new URLSearchParams(Object.entries(next).filter(([, value]) => value)).toString();
    window.history.replaceState(null, "", `/equipment${search ? `?${search}` : ""}`);
  }

  const change = (event) => changeFilters({ ...filters, [event.target.name]: event.target.value });

  return <>
    <Heading title="Оборудование"><a className="button primary" href="/equipment/new">Добавить оборудование</a></Heading>
    <section className="panel filters" aria-label="Фильтры оборудования:">
      <label className="search">Поиск<input name="q" placeholder="Инвентарный номер" value={filters.q || ""} onChange={change} /></label>
      <label>Местонахождение<select name="location_id" value={filters.location_id || ""} onChange={change}>
        <option value="">Все местонахождения</option><ListOptions entries={lists.data?.[0] || []} />
      </select></label>
      <label>Сотрудник<select name="employee_id" value={filters.employee_id || ""} onChange={change}>
        <option value="">Все сотрудники</option><ListOptions entries={lists.data?.[1] || []} />
      </select></label>
      <label>Состояние<select name="condition" value={filters.condition || ""} onChange={change}>
        <option value="">Все состояния</option><option value="working">Рабочее</option><option value="broken">Нерабочее</option>
      </select></label>
      <label>Фотографии<select name="has_photos" value={filters.has_photos || ""} onChange={change}>
        <option value="">Любое</option><option value="true">Есть фотографии</option><option value="false">Нет фотографий</option>
      </select></label>
      {query && <button className="button" onClick={() => changeFilters({})}>Очистить фильтры</button>}
    </section>
    <ErrorMessage error={lists.error} />
    <DataState state={results}>{(rows) => <div className="panel table-wrap">
      {rows.length ? <table>
        <caption>{rows.length} {rows.length === 1 ? "шт." : "шт."}</caption>
        <thead><tr><th>Оборудование</th><th>Инвентарный номер</th><th>Местонахождение</th><th>Сотрудник</th><th>Состояние</th></tr></thead>
        <tbody>{rows.map((entry) => <tr key={entry.id}>
          <td><a className="item-link" href={equipmentPath(entry.id)}>
            {entry.photo_id && <img className="thumb" src={photoPath(entry.photo_id)} alt="" loading="lazy" />}
            <span>{entry.name}<small>#{entry.id}</small></span>
          </a></td>
          <td>{entry.part_number || dash}</td><td>{entry.location || dash}</td><td>{entry.employee || dash}</td>
          <td><Badge condition={entry.condition} /></td>
        </tr>)}</tbody>
      </table> : <p className="empty">{query ? "Никакое оборудование не соответствует фильтру." : "Никакого оборудования ещё не было добавлено."}</p>}
    </div>}</DataState>
  </>;
}

function EquipmentForm({ existing, lists }) {
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const data = {
      name: form.get("name"),
      part_number: form.get("part_number") || null,
      location_id: Number(form.get("location_id")) || null,
      employee_id: Number(form.get("employee_id")) || null,
      condition: form.get("condition"),
    };
    setBusy(true);
    setError(null);
    try {
      if (existing) {
        await api(equipmentPath(existing.id), { method: "PUT", body: data });
        location.assign(equipmentPath(existing.id));
      } else {
        const payload = new FormData();
        payload.append("data", JSON.stringify(data));
        form.getAll("photos").filter((file) => file.name).forEach((file) => payload.append("photos", file));
        const result = await api("/equipment", { method: "POST", body: payload });
        location.assign(equipmentPath(result.id));
      }
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  return <form className="panel edit-form" onSubmit={submit}>
    <fieldset disabled={busy}>
      <label>Название оборудования<input name="name" required maxLength={200} defaultValue={existing?.name} /></label>
      <label>Инвентарный номер<input name="part_number" maxLength={200} defaultValue={existing?.part_number || ""} /></label>
      <label>Местонахождение<select name="location_id" defaultValue={existing?.location_id || ""}>
        <option value="">Нет местонахождения</option><ListOptions entries={lists[0]} />
      </select></label>
      <label>Ответственный сотрудник<select name="employee_id" defaultValue={existing?.employee_id || ""}>
        <option value="">Не назначен</option><ListOptions entries={lists[1]} />
      </select></label>
      <label>Состояние<select name="condition" defaultValue={existing?.condition || "working"}>
        <option value="working">Рабочее</option><option value="broken">Нерабочее</option>
      </select></label>
      {!existing && <label>Photos<input type="file" name="photos" multiple accept="image/jpeg,image/png,image/webp,image/gif" />
        <small>До 10 фото, 10 MiB каждая.</small></label>}
    </fieldset>
    <ErrorMessage error={error} />
    <div className="actions">
      <button className="button primary" disabled={busy}>{busy ? "Сохраняем…" : "Сохранить оборудование"}</button>
      <a className="button" href={existing ? equipmentPath(existing.id) : "/equipment"}>Cancel</a>
    </div>
  </form>;
}

function Editor({ id }) {
  const state = useData(async (signal) => Promise.all([
    loadLists(signal),
    id ? api(equipmentPath(id), { signal }) : Promise.resolve(null),
  ]), id || "new");
  return <>
    <a className="back" href={id ? equipmentPath(id) : "/equipment"}>← {id ? "Детали об оборудовании" : "Оборудование"}</a>
    <Heading title={id ? "Редактировать оборудование" : "Добавить оборудование"} />
    <DataState state={state}>{([lists, existing]) => <EquipmentForm lists={lists} existing={existing} />}</DataState>
  </>;
}

const eventLabels = {
  bought: "Куплено", moved: "Перемещено", assigned: "Назначен ответственный сотрудник", unassigned: "Снято назначение с ответственного сотрудника",
  broken: "Помечено нерабочим", fixed: "Помечено рабочим", details_changed: "Детали изменены",
  photo_added: "Фото добавлено", photo_deleted: "Фото удалено",
};
const fieldLabels = { name: "Название", part_number: "Серийный номер", location: "Местонахождение", employee: "Сотрудник", condition: "Состояние" };

function valueLabel(value) {
  return (value && typeof value === "object" ? value.name : value) || dash;
}

function EventDetails({ entry }) {
  const data = entry.details;
  if (entry.event_type === "photo_added" || entry.event_type === "photo_deleted") return <p>{data.original_filename}</p>;
  if (entry.event_type === "bought") {
    return <p>{[data.name, data.part_number, data.location, data.employee, data.condition].filter(Boolean).join(" · ")}</p>;
  }
  return Object.entries(data).map(([field, change]) =>
    <p key={field}>{fieldLabels[field]} · {valueLabel(change.from)} → {valueLabel(change.to)}</p>
  );
}

function Details({ id }) {
  const [version, setVersion] = useState(0);
  const state = useData((signal) => api(equipmentPath(id), { signal }), `${id}/${version}`);
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);
  const path = equipmentPath(id);

  async function mutate(url, options, redirect) {
    setBusy(true);
    setError(null);
    try {
      await api(url, options);
      if (redirect) location.assign(redirect);
      else setVersion((previous) => previous + 1);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <a className="back" href="/equipment">← Equipment</a>
    <DataState state={state}>{(entry) => <>
      <Heading title={entry.name}><a className="button primary" href={`${path}/edit`}>Редактировать оборудование</a></Heading>
      <ErrorMessage error={error} />
      <div className="details-grid">
        <section className="panel section">
          <h2>Детали об оборудовании</h2>
          <dl>
            <div><dt>ID оборудования</dt><dd>#{entry.id}</dd></div>
            <div><dt>Инвентарный номер</dt><dd>{entry.part_number || dash}</dd></div>
            <div><dt>Местонахождение</dt><dd>{entry.location || dash}</dd></div>
            <div><dt>Ответственный сотрудник</dt><dd>{entry.employee || dash}</dd></div>
            <div><dt>Состояние</dt><dd><Badge condition={entry.condition} /></dd></div>
          </dl>
          <button className="button danger" disabled={busy} onClick={() => {
            if (confirm(`Delete “${entry.name}” (#${id}) and all its photos and history?`)) {
              mutate(path, { method: "DELETE" }, "/equipment");
            }
          }}>Удалить оборудование</button>
        </section>
        <section className="panel section">
          <h2>История</h2>
          <ol className="timeline">{entry.history.map((record) => <li key={record.id}>
            <strong>{eventLabels[record.event_type]}</strong>
            <time dateTime={record.occurred_at}>{new Date(record.occurred_at).toLocaleString()}</time>
            <EventDetails entry={record} />
          </li>)}</ol>
        </section>
        <section className="panel section photo-section">
          <h2>Фото</h2>
          <form className="upload" onSubmit={(event) => {
            event.preventDefault();
            mutate(`${path}/photos`, { method: "POST", body: new FormData(event.currentTarget) });
          }}>
            <label>Добавить фото<input type="file" name="photos" multiple required accept="image/jpeg,image/png,image/webp,image/gif" />
              <small>До 10 фото, 10 MiB каждое.</small></label>
            <button className="button" disabled={busy}>Upload</button>
          </form>
          {entry.photos.length ? <div className="gallery">{entry.photos.map((photo) => <figure key={photo.id}>
            <a href={photoPath(photo.id)}><img src={photoPath(photo.id)} alt={photo.original_filename} loading="lazy" /></a>
            <figcaption>{photo.original_filename}</figcaption>
            <button className="button danger" disabled={busy} onClick={() => {
              if (confirm(`Удалить фото “${photo.original_filename}”?`)) {
                mutate(`${path}/photos/${photo.id}`, { method: "DELETE" });
              }
            }}>Удалить фото</button>
          </figure>)}</div> : <p>Фото ещё не было добавлено.</p>}
        </section>
      </div>
    </>}</DataState>
  </>;
}

function ListManager({ kind }) {
  const label = kind === "locations" ? "location" : "employee";
  const path = `/lists/${kind}`;
  const [version, setVersion] = useState(0);
  const state = useData((signal) => api(path, { signal }), `${kind}/${version}`);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("");
  const [error, setError] = useState();
  const [busy, setBusy] = useState(false);

  async function mutate(url, options) {
    setError(null);
    setBusy(true);
    try {
      await api(url, options);
      setEditing(null);
      setName("");
      setVersion((previous) => previous + 1);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel section">
    <form className="list-form" onSubmit={(event) => {
      event.preventDefault();
      mutate(editing ? `${path}/${editing}` : path, { method: editing ? "PUT" : "POST", body: { name } });
    }}>
      <label>{editing ? `Переименовать ${label}` : `Новый ${label}`}
        <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={200} />
      </label>
      <button className="button primary" disabled={busy}>{editing ? "Сохранить название" : `Добавить ${label}`}</button>
      {editing && <button type="button" className="button" disabled={busy} onClick={() => {
        setEditing(null); setName(""); setError(null);
      }}>Cancel</button>}
    </form>
    <ErrorMessage error={error} />
    {error?.detail?.equipment && <ul className="blocked-items">{error.detail.equipment.map((entry) =>
      <li key={entry.id}><a href={equipmentPath(entry.id)}>{entry.name} (#{entry.id})</a>
        {entry.part_number && ` · ${entry.part_number}`}</li>
    )}</ul>}
    <DataState state={state}>{(entries) => entries.length ? <div className="table-wrap">
      <table>
        <thead><tr><th>Имя</th><th>Назначенного оборудования</th><th>Действия</th></tr></thead>
        <tbody>{entries.map((entry) => <tr key={entry.id}>
          <td>{entry.name} <small>#{entry.id}</small></td>
          <td>{entry.equipment_count ? <a href={`/equipment?${kind === "locations" ? "location_id" : "employee_id"}=${entry.id}`}>
            {entry.equipment_count} {entry.equipment_count === 1 ? "шт." : "шт."}
          </a> : "0"}</td>
          <td className="actions">
            <button className="button" disabled={busy} onClick={() => {
              setEditing(entry.id); setName(entry.name); setError(null);
            }}>Переименовать</button>
            <button className="button danger" disabled={busy} onClick={() => {
              if (confirm(`Удалить “${entry.name}”? Используемые записи не могут быть удалены.`)) {
                mutate(`${path}/${entry.id}`, { method: "DELETE" });
              }
            }}>Удалить</button>
          </td>
        </tr>)}</tbody>
      </table>
    </div> : <p>Никаких {kind} не было создано.</p>}</DataState>
  </section>;
}

function Lists() {
  const kind = new URLSearchParams(location.search).get("tab") === "employees" ? "employees" : "locations";
  return <>
    <Heading title="Списки" />
    <nav className="tabs" aria-label="Виды списков">
      {["locations", "employees"].map((entry) => <a href={`/lists?tab=${entry}`} key={entry}
        aria-current={entry === kind ? "page" : undefined}>{entry === "locations" ? "Местонаходжения" : "Сотрудники"}</a>)}
    </nav>
    <ListManager kind={kind} />
  </>;
}

function App() {
  const path = location.pathname.replace(/\/$/, "") || "/";
  const match = /^\/equipment\/(\d+)(\/edit)?$/.exec(path);
  let page = <><Heading title="Page not found" /><a href="/">Return to dashboard</a></>;
  if (path === "/") page = <Dashboard />;
  if (path === "/equipment") page = <Inventory />;
  if (path === "/equipment/new") page = <Editor />;
  if (path === "/lists") page = <Lists />;
  if (match) page = match[2] ? <Editor id={match[1]} /> : <Details id={match[1]} />;

  return <>
    <header className="top"><div className="shell bar">
      <a className="brand" href="/">Учет оборудования</a>
      <nav aria-label="Main navigation">
        {[["/", "Главная"], ["/equipment", "Оборудование"], ["/lists", "Списки"]].map(([url, label]) =>
          <a href={url} key={url} aria-current={path === url || (url !== "/" && path.startsWith(url + "/")) ? "page" : undefined}>{label}</a>
        )}
      </nav>
    </div></header>
    <main className="shell">{page}</main>
  </>;
}

createRoot(document.getElementById("root")).render(<App />);
