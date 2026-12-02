"""Create one local demo account for each BIYAHERO role.

Run: python database/seed_roles.py
New passwords are random and shown only when an account is first created.
"""
import os
import secrets
import sqlite3
import sys

from werkzeug.security import generate_password_hash

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from database.role_migrations import apply_role_migrations

db_path = os.path.join(ROOT, "database", "biyahero.db")
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
with open(os.path.join(ROOT, "database", "schema.sql"), encoding="utf-8") as f:
    conn.executescript(f.read())
apply_role_migrations(conn)

accounts = [
    ("Demo Passenger", "passenger@biyahero.local", "passenger"),
    ("Route Admin", "route.admin@biyahero.local", "route_admin"),
    ("System Admin", "system.admin@biyahero.local", "system_admin"),
]
print("New local demo logins (save these passwords now):")
for name, email, role in accounts:
    existing = conn.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
    if existing:
        print(f"{role}: {email} (already exists; password was not changed)")
        continue
    password = secrets.token_urlsafe(20)
    conn.execute("INSERT INTO users(fullname,email,password_hash,role) VALUES(?,?,?,?)",
                 (name, email, generate_password_hash(password), role))
    print(f"{role}: {email}  password: {password}")
conn.commit()
conn.close()
