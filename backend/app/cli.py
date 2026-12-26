"""Admin commands.

    python -m app.cli create-admin --email admin@college.edu --name "Registrar" --college "MIT ADT University"
    python -m app.cli server-secret      prints this server's signing key, made once and kept in the database
"""
import argparse
import getpass

from app.core.db import Base, SessionLocal, engine
from app.services.accounts import ensure_admin


def main() -> None:
    p = argparse.ArgumentParser(prog="python -m app.cli")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create-admin", help="Create the first college admin account")
    c.add_argument("--email", required=True)
    c.add_argument("--name", default="College Admin")
    c.add_argument("--college", required=True, help="College name exactly as printed on ID cards")
    sub.add_parser("server-secret", help="Print the signing key kept in the database, making it on first use")
    args = p.parse_args()
    if args.cmd == "server-secret":
        print(server_secret())
        return
    import app.models  # noqa: F401
    Base.metadata.create_all(engine)
    password = getpass.getpass("Password for the admin (min 8 characters): ")
    if len(password) < 8:
        raise SystemExit("Password too short.")
    with SessionLocal() as db:
        user = ensure_admin(db, email=args.email, password=password, name=args.name, institution_name=args.college)
        db.commit()
        print(f"Admin ready: {user.email}")


def server_secret() -> str:
    """For hosts where secrets are awkward to set: a random signing key, made once and kept in the database so sign-ins
    survive restarts. Run after migrations."""
    import secrets
    from app.models import StoredFile
    with SessionLocal() as db:
        row = db.get(StoredFile, "_server/secret_key")
        if row is None:
            key = secrets.token_urlsafe(48).encode()
            row = StoredFile(key="_server/secret_key", data=key, size=len(key))
            db.add(row)
            db.commit()
        return row.data.decode()


if __name__ == "__main__":
    main()
