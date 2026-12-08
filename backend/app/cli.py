"""Admin commands.

    python -m app.cli create-admin --email admin@college.edu --name "Registrar" --college "MIT ADT University"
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
    args = p.parse_args()
    import app.models  # noqa: F401
    Base.metadata.create_all(engine)
    password = getpass.getpass("Password for the admin (min 8 characters): ")
    if len(password) < 8:
        raise SystemExit("Password too short.")
    with SessionLocal() as db:
        user = ensure_admin(db, email=args.email, password=password, name=args.name, institution_name=args.college)
        db.commit()
        print(f"Admin ready: {user.email}")


if __name__ == "__main__":
    main()
