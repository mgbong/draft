# Biyahero

A public transport navigation prototype for Cebu City.

---

## ⚠️ Important — Do NOT open HTML files directly or with Live Server

Always access the app through Flask. Opening files with VS Code Live Server
(port 5500) or by double-clicking the HTML file will break signups and login
because the API calls won't reach the Flask backend.

**Correct URL:** http://127.0.0.1:5000  
**Wrong:** http://127.0.0.1:5500 or file:///...

---

## Requirements

- Python 3.10 or newer — https://www.python.org/downloads/
- That's it. SQLite is built into Python.

## Setup (do this once on every machine)

1. Open a terminal in this folder.

2. Install dependencies:
   ```
   pip install -r requirements.txt
   ```

3. Create the database (only needed the first time):
   ```
   python database/init_db.py
   ```

## Running the app

```
python app.py
```

Then open your browser and go to: **http://127.0.0.1:5000**

## Staff accounts and role access

The app upgrades the SQLite database when it starts. It copies old commuter accounts into the new `users` table as passengers.

Create one local demo account per role:

```
python database/seed_roles.py
```

Save the new passwords shown in the terminal. They are random, stored as password hashes, and are not shown again. The system admin opens `/html/AdminDashboard.html` (accounts, roles, permissions, settings, audit logs); route staff open `/html/RouteAdminDashboard.html`. Do not use the demo logins for a public server.

The role permissions and API map are in [docs/permissions.md](docs/permissions.md). Run the role checks with `python -m unittest -v test_role_system` and the trip planner checks with `python -X utf8 test_routing.py`.

To stop the app, press `Ctrl + C` in the terminal.

---

## Accessing from another device on the same Wi-Fi

By default Flask only accepts connections from the same machine (127.0.0.1).
To let other devices on the same network open the app:

1. Run Flask with host 0.0.0.0:
   ```
   python app.py --host
   ```
2. Find your machine's local IP address:
   - Windows: run `ipconfig` in a terminal, look for IPv4 Address (e.g. 192.168.1.5)
3. On the other device, open: **http://192.168.1.5:5000**

---

## Notes

- The database file is at `database/biyahero.db`.
- Uploaded driver documents are saved in the `uploads/` folder.
- Do **not** expose this to the public internet — it uses Flask's development server.
