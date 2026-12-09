from sqlalchemy import inspect, text
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from app.config import settings
from app.db import Base, engine
from app import models  # noqa: F401
from app.routers import auth_audit, revisions, schedules

Base.metadata.create_all(bind=engine)

def _ensure_user_columns() -> None:
    """create_all() never alters existing tables, so add the new columns by hand (SQLite)."""
    existing = {c["name"] for c in inspect(engine).get_columns("portal_users")}
    wanted = {
        "is_active": "INTEGER NOT NULL DEFAULT 1",
        "failed_attempts": "INTEGER NOT NULL DEFAULT 0",
        "locked_until": "DATETIME",
    }
    with engine.begin() as conn:
        for col, ddl in wanted.items():
            if col not in existing:
                conn.execute(text(f"ALTER TABLE portal_users ADD COLUMN {col} {ddl}"))


_ensure_user_columns()

def _ensure_snapshot_columns() -> None:
    """create_all() never alters existing tables, so add the new column by hand (SQLite)."""
    existing = {c["name"] for c in inspect(engine).get_columns("schedule_snapshots")}
    if "parent_id" not in existing:
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE schedule_snapshots ADD COLUMN parent_id VARCHAR(64)"))


_ensure_snapshot_columns()

app = FastAPI(
    title=settings.app_name,
    version="2.0.0",
)

allowed_origins = [
    origin.strip()
    for origin in settings.cors_origins.split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(GZipMiddleware, minimum_size=1000)
app.include_router(schedules.router)
app.include_router(revisions.router)
app.include_router(auth_audit.router)


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "ifb-scheduling-api"}
