import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.core import clock
from app.core.config import get_settings
from app.core.db import Base, engine
from app.modules import admin, assignments, auth, community, study, classes, extensions, grading, misc, reports, submissions

log = logging.getLogger("academia360")
settings = get_settings()

@asynccontextmanager
async def lifespan(_: FastAPI):
    import app.models  # noqa: F401  (register tables)
    if settings.auto_create_tables:
        Base.metadata.create_all(engine)
    if settings.admin_email and settings.admin_password:
        from app.core.db import SessionLocal
        from app.services.accounts import ensure_admin
        with SessionLocal() as db:
            ensure_admin(db, email=settings.admin_email, password=settings.admin_password,
                         name=settings.admin_name, institution_name=settings.institution_name)
            db.commit()
    from app.services import local_marker
    local_marker.warm()
    yield


app = FastAPI(title="ACADEMIA 360 API", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_list, allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse({"detail": "Something went wrong on our side. The error has been logged."}, status_code=500)


for r in (auth, admin, study, community, classes, assignments, submissions, grading, extensions, reports, misc):
    app.include_router(r.router)


@app.get("/api/health")
def health():
    return {"status": "ok", "server_time": clock.now()}


# Serve the built frontend (single-page app) when present.
DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        target = DIST / path
        if path and target.is_file() and DIST in target.resolve().parents:
            return FileResponse(target)
        return FileResponse(DIST / "index.html")
