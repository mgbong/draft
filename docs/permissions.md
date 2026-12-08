# BIYAHERO roles and permissions

Public route search, route information, updates, and fare estimates are open to guests. Accounts use one role: `passenger` (the default), `route_admin`, or `system_admin`.

| Action | Guest | Passenger | Route admin | System admin |
| --- | --- | --- | --- | --- |
| Search routes, compare options, view fares and updates | Yes | Yes | Yes | Yes |
| Submit report and view own report status | No / login | Yes | Yes | Yes |
| View all reports and review them | No | No | Yes | Only with route access |
| Create or edit route, stop, fare, service update | No | No | Yes | Only with route access |
| Manage user accounts, roles, and account status | No | No | No | Yes (`/html/AdminDashboard.html`) |
| Grant route content access | No | No | No | Yes |
| Change system settings and view audit history | No | No | No | Yes (`/html/AdminDashboard.html`) |
| Edit audit history | No | No | No | Never |

System admin home is accounts, roles, permissions, settings, and audit logs. Route reports and transit data editing live on the Route Information Administrator Dashboard (`/html/RouteAdminDashboard.html`) for route staff, or for a system admin only when `can_manage_routes` is granted. Legacy `/html/staff-route-desk.html` redirects there.

Route content access for a system admin is an explicit `can_manage_routes` grant. It does not change that user's single role. The last active system admin cannot be demoted or deactivated, and an admin cannot change their own role.

Admin Dashboard → Settings has Account Settings (own profile, password, and preferences via `/api/me` + `/api/profile/update`), plus system-wide Security and Notification keys in `system_settings`. Security settings drive password rules, login lockouts, and session lifetime. Notification toggles gate live route updates, traffic alerts, and route changes on the public Updates feed.

**Live updates are split by role:**
- **Route Information Admin → Updates** submits route service advisories and verified reroutes as **drafts** via `/api/staff/advisories` and `/api/staff/reroutes`.
- **System Admin → Live updates** only **displays** those updates and **Approve** / **Decline** them (`POST /api/admin/live-updates/review`). Approve publishes to the guest Updates page; Decline archives and hides the post. System Admin does not compose route updates here.

Saved trips are available for passengers when `saved_routes_enabled` is `true` (default). Guests can still keep a trip on this device.

Reports begin as `pending`. Only a route admin (or an explicitly granted system admin) can move them through `under_review`, `approved`, `rejected`, and `resolved`. Review notes are saved. A report only changes its own review record; it never writes route or fare data. Any route or fare update is a separate staff action after review.

## API map

| API | Access |
| --- | --- |
| `POST /api/routes/search`, `POST /api/fares/estimate`, `GET /api/route-info`, `GET /api/advisories`, `GET /api/reroutes`, `GET /api/updates` | Public |
| `POST /api/commuter/signup`, `POST /api/login`, `POST /api/logout` | Public |
| `GET /api/me`, `POST /api/profile/update` | Signed in |
| `POST /api/reports` | Passenger; rate limited |
| `GET /api/reports/mine`, `GET /api/reports/<id>` | Signed in; own report only |
| `GET /api/staff/reports`, `POST /api/staff/reports/<id>/review`, `GET /api/staff/queue` | Route admin; system admin with route grant |
| `GET /api/staff/overview` | Route admin; system admin with route grant |
| `GET/POST /api/staff/routes`, `PUT/DELETE /api/staff/routes/<id>`, `PUT /api/staff/routes/<id>/stops` | Route admin; system admin with route grant |
| `GET/POST /api/staff/stops`, `PUT/DELETE /api/staff/stops/<id>` | Route admin; system admin with route grant |
| `GET/POST /api/staff/fares`, `PUT/DELETE /api/staff/fares/<id>` | Route admin; system admin with route grant |
| `GET /api/staff/updates`, `PUT/DELETE /api/staff/updates/<advisory-or-reroute>/<id>`, `POST /api/staff/advisories`, `POST /api/staff/reroutes`, `POST /api/staff/review` | Route admin; system admin with route grant |
| `GET /api/admin/users`, `POST /api/admin/users`, `PATCH /api/admin/users/<id>`, `POST /api/admin/users/<id>/reset-password`, `GET/PUT /api/admin/settings`, `GET /api/admin/audit-logs` | System admin |

Account statuses: `pending`, `approved`, `suspended`, `declined`. Only `approved` accounts can sign in (`is_active` stays in sync). Public passenger sign-up starts as `approved`. Admin-created accounts default to `pending`. Route/report access for a system admin still needs the explicit `can_manage_routes` grant. The last approved system administrator cannot be demoted or moved off `approved`.

Missing login returns 401. A signed-in user without the needed role gets 403. Audit entries are protected from update and delete by SQLite triggers.
