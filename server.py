import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from http import cookies
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse


ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("SMARTEDU_DB_PATH", ROOT / "data" / "smartedu.sqlite3"))
PASSWORD_ITERATIONS = 310_000
SESSION_SECONDS = 7 * 24 * 60 * 60
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]{3,32}$")
SCHOOL_DATA_COLLECTIONS = ("fees", "marks", "timetable", "notices", "attendance", "teacherAttendance")
ADMIN_DATA_COLLECTIONS = ("fees", "marks", "timetable", "notices", "teacherAttendance")
TEACHER_DATA_COLLECTIONS = ("marks", "timetable", "notices", "attendance")
STUDENT_DATA_COLLECTIONS = ("fees", "marks", "timetable", "notices", "attendance")
PRINCIPAL_DATA_COLLECTIONS = ("fees", "marks", "timetable", "notices", "attendance", "teacherAttendance")
PARENT_DATA_COLLECTIONS = ("fees", "marks", "timetable", "notices", "attendance")
FAILURES = {}
DUMMY_SALT = bytes(16)
DUMMY_HASH = hashlib.pbkdf2_hmac("sha256", b"not-a-real-password", DUMMY_SALT, PASSWORD_ITERATIONS)


@contextmanager
def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize():
    with connect() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                username_normalized TEXT NOT NULL UNIQUE,
                role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student', 'principal', 'parent')),
                name TEXT NOT NULL,
                profile_json TEXT NOT NULL DEFAULT '{}',
                password_salt BLOB NOT NULL,
                password_hash BLOB NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL,
                portal_role TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS school_data (
                collection TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
            """
        )
        user_schema = db.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'"
        ).fetchone()["sql"].lower()
        if "'principal'" not in user_schema or "'parent'" not in user_schema:
            db.execute("PRAGMA foreign_keys = OFF")
            try:
                db.execute("BEGIN IMMEDIATE")
                db.execute("ALTER TABLE sessions RENAME TO sessions_legacy")
                db.execute("ALTER TABLE users RENAME TO users_legacy")
                db.execute(
                    """CREATE TABLE users (
                        id TEXT PRIMARY KEY,
                        username TEXT NOT NULL,
                        username_normalized TEXT NOT NULL UNIQUE,
                        role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student', 'principal', 'parent')),
                        name TEXT NOT NULL,
                        profile_json TEXT NOT NULL DEFAULT '{}',
                        password_salt BLOB NOT NULL,
                        password_hash BLOB NOT NULL,
                        created_at INTEGER NOT NULL
                    )"""
                )
                db.execute(
                    """CREATE TABLE sessions (
                        token_hash TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        expires_at INTEGER NOT NULL,
                        portal_role TEXT NOT NULL DEFAULT ''
                    )"""
                )
                db.execute(
                    """INSERT INTO users
                       SELECT id, username, username_normalized, role, name, profile_json,
                              password_salt, password_hash, created_at
                       FROM users_legacy"""
                )
                db.execute(
                    """INSERT INTO sessions(token_hash, user_id, expires_at, portal_role)
                       SELECT token_hash, user_id, expires_at, '' FROM sessions_legacy"""
                )
                db.execute("DROP TABLE sessions_legacy")
                db.execute("DROP TABLE users_legacy")
                db.execute("CREATE INDEX sessions_expiry ON sessions(expires_at)")
                db.commit()
            except Exception:
                db.rollback()
                raise
            finally:
                db.execute("PRAGMA foreign_keys = ON")
        session_columns = {
            row["name"] for row in db.execute("PRAGMA table_info(sessions)").fetchall()
        }
        if "portal_role" not in session_columns:
            db.execute("ALTER TABLE sessions ADD COLUMN portal_role TEXT NOT NULL DEFAULT ''")
        db.execute(
            """CREATE TABLE IF NOT EXISTS parent_students (
                parent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                PRIMARY KEY(parent_id, student_id)
            )"""
        )
        admin = db.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1").fetchone()
        if not admin:
            password = os.environ.get("SMARTEDU_ADMIN_PASSWORD")
            if password and len(password) < 8:
                raise ValueError("SMARTEDU_ADMIN_PASSWORD must contain at least 8 characters.")
            password = password or secrets.token_urlsafe(16)
            salt = secrets.token_bytes(16)
            db.execute(
                """INSERT INTO users
                   (id, username, username_normalized, role, name, password_salt, password_hash, created_at)
                   VALUES ('admin', 'admin', 'admin', 'admin', 'Administrator', ?, ?, ?)""",
                (salt, hash_password(password, salt), int(time.time())),
            )
            print("SmartEdu first-run administrator account")
            print("  Login ID: admin")
            print("  Password: " + password)
            print("  Save this password; it will not be shown again.")


def hash_password(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)


def public_user(row, db=None):
    role = row["role"]
    account_role = row["account_role"] if "account_role" in row.keys() else role
    try:
        profile = json.loads(row["profile_json"] or "{}")
    except (TypeError, json.JSONDecodeError):
        profile = {}
    user = {"id": row["id"], "role": role, "user": row["username"],
            "name": row["name"], **profile}
    if role == "parent":
        if account_role == "student":
            user["children"] = [row["id"]]
        elif db is not None:
            user["children"] = [
                link["student_id"] for link in db.execute(
                    "SELECT student_id FROM parent_students WHERE parent_id = ? ORDER BY student_id",
                    (row["id"],),
                ).fetchall()
            ]
    return user


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args))

    def send_json(self, status, value, headers=None):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if headers:
            for name, value in headers.items():
                self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            "base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
        )
        super().end_headers()

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length < 1 or length > 2_097_152:
            return None
        try:
            value = json.loads(self.rfile.read(length))
            return value if isinstance(value, dict) else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def cookie_token(self):
        jar = cookies.SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
            return jar["smartedu_session"].value if "smartedu_session" in jar else None
        except (cookies.CookieError, KeyError):
            return None

    def current_user(self, db):
        token = self.cookie_token()
        if not token:
            return None
        row = db.execute(
            """SELECT users.*, sessions.portal_role FROM sessions
               JOIN users ON users.id = sessions.user_id
               WHERE sessions.token_hash = ? AND sessions.expires_at > ?""",
            (hashlib.sha256(token.encode()).hexdigest(), int(time.time())),
        ).fetchone()
        if not row:
            return None
        user = dict(row)
        user["account_role"] = user["role"]
        if user["account_role"] == "parent":
            return None
        portal_role = user["portal_role"]
        if portal_role not in ("admin", "teacher", "student", "principal", "parent"):
            portal_role = user["role"]
        if portal_role == "parent" and user["account_role"] not in ("student", "parent"):
            portal_role = user["account_role"]
        user["role"] = portal_role
        return user

    def set_session(self, user_id, portal_role):
        token = secrets.token_urlsafe(32)
        with connect() as db:
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (int(time.time()),))
            db.execute(
                """INSERT INTO sessions(token_hash, user_id, expires_at, portal_role)
                   VALUES (?, ?, ?, ?)""",
                (hashlib.sha256(token.encode()).hexdigest(), user_id,
                 int(time.time()) + SESSION_SECONDS, portal_role),
            )
        cookie = cookies.SimpleCookie()
        cookie["smartedu_session"] = token
        cookie["smartedu_session"]["path"] = "/"
        cookie["smartedu_session"]["httponly"] = True
        cookie["smartedu_session"]["samesite"] = "Lax"
        cookie["smartedu_session"]["max-age"] = SESSION_SECONDS
        self.send_json(200, {"user": self.find_user(user_id, portal_role)}, {"Set-Cookie": cookie["smartedu_session"].OutputString()})

    def find_user(self, user_id, portal_role=None):
        with connect() as db:
            row = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            if row and portal_role and portal_role != row["role"]:
                row = {**dict(row), "account_role": row["role"], "role": portal_role}
            return public_user(row, db) if row else None

    def limited(self, key):
        now = time.time()
        attempts = [stamp for stamp in FAILURES.get(key, []) if now - stamp < 900]
        FAILURES[key] = attempts
        return len(attempts) >= 8

    def record_failure(self, key):
        FAILURES.setdefault(key, []).append(time.time())

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/me":
            with connect() as db:
                row = self.current_user(db)
                self.send_json(200, {"user": public_user(row, db) if row else None})
            return
        if path == "/api/data":
            with connect() as db:
                user = self.current_user(db)
                if not user:
                    self.send_json(401, {"error": "Sign in to access school data."})
                    return
                self.send_json(200, self.school_data(db, user))
            return
        if path.startswith("/api/"):
            self.send_json(404, {"error": "Not found."})
            return
        if path not in ("/", "/index.html", "/style.css", "/script.js"):
            self.send_json(404, {"error": "Not found."})
            return
        return super().do_GET()

    def do_HEAD(self):
        if urlparse(self.path).path not in ("/", "/index.html", "/style.css", "/script.js"):
            self.send_json(404, {"error": "Not found."})
            return
        return super().do_HEAD()

    def do_POST(self):
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            self.send_json(404, {"error": "Not found."})
            return
        data = self.read_json()
        if data is None:
            self.send_json(400, {"error": "Send a valid JSON request."})
            return
        if path == "/api/login":
            self.login(data)
        elif path == "/api/register":
            self.register(data)
        elif path == "/api/logout":
            self.logout()
        elif path == "/api/accounts":
            self.create_account(data)
        elif path == "/api/data/import":
            self.import_school_data(data)
        else:
            self.send_json(404, {"error": "Not found."})

    def login(self, data):
        expected_role = data.get("role")
        username = str(data.get("user", "")).strip()
        password = data.get("password", "")
        if expected_role not in ("admin", "teacher", "student", "principal", "parent") or not isinstance(password, str) or len(password) > 128 or not USERNAME_PATTERN.fullmatch(username):
            self.send_json(400, {"error": "Choose a portal and enter a valid login ID and password."})
            return
        key = (self.client_address[0], username.casefold())
        if self.limited(key):
            self.send_json(429, {"error": "Too many sign-in attempts. Try again in 15 minutes."})
            return
        with connect() as db:
            row = db.execute(
                "SELECT * FROM users WHERE username_normalized = ?", (username.casefold(),)
            ).fetchone()
            salt = row["password_salt"] if row else DUMMY_SALT
            expected = row["password_hash"] if row else DUMMY_HASH
            valid = hmac.compare_digest(hash_password(password, salt), expected)
            valid = valid and row is not None and (
                row["role"] == expected_role
                if expected_role != "parent"
                else row["role"] == "student"
            )
        if not valid:
            self.record_failure(key)
            self.send_json(401, {"error": "That login ID or password is not correct."})
            return
        FAILURES.pop(key, None)
        self.set_session(row["id"], expected_role)

    def register(self, data):
        name = str(data.get("name", "")).strip()
        username = str(data.get("user", "")).strip()
        class_name = str(data.get("cls", "")).strip()
        password = data.get("password", "")
        if not 2 <= len(name) <= 80 or not USERNAME_PATTERN.fullmatch(username):
            self.send_json(400, {"error": "Add your name and a login ID (3–32 letters, numbers, dots, dashes or underscores)."})
            return
        if not 2 <= len(class_name) <= 24:
            self.send_json(400, {"error": "Enter your class or grade."})
            return
        if not isinstance(password, str) or len(password) < 8 or len(password) > 128:
            self.send_json(400, {"error": "Use a password between 8 and 128 characters."})
            return
        salt = secrets.token_bytes(16)
        user_id = secrets.token_hex(12)
        profile = {"cls": class_name, "roll": "", "parent": "", "phone": ""}
        try:
            with connect() as db:
                db.execute(
                    """INSERT INTO users
                       (id, username, username_normalized, role, name, profile_json, password_salt, password_hash, created_at)
                       VALUES (?, ?, ?, 'student', ?, ?, ?, ?, ?)""",
                    (user_id, username, username.casefold(), name, json.dumps(profile),
                     salt, hash_password(password, salt), int(time.time())),
                )
        except sqlite3.IntegrityError:
            self.send_json(409, {"error": "That login ID is already registered. Choose another."})
            return
        self.set_session(user_id, "student")

    def create_account(self, data):
        with connect() as db:
            admin = self.current_user(db)
            if not admin or admin["role"] != "admin":
                self.send_json(403, {"error": "Administrator access is required to create accounts."})
                return
        role = data.get("role")
        name = str(data.get("name", "")).strip()
        username = str(data.get("user", "")).strip()
        password = data.get("pass", "")
        if role not in ("teacher", "student", "principal") or not 2 <= len(name) <= 80:
            self.send_json(400, {"error": "A valid account name and role are required."})
            return
        if not USERNAME_PATTERN.fullmatch(username):
            self.send_json(400, {"error": "Login IDs must be 3–32 letters, numbers, dots, dashes or underscores."})
            return
        if not isinstance(password, str) or len(password) < 8 or len(password) > 128:
            self.send_json(400, {"error": "Use a password between 8 and 128 characters."})
            return
        fields = {
            "student": ("cls", "roll", "parent", "phone"),
            "teacher": ("subject", "qual", "phone"),
            "principal": ("qual", "phone"),
        }[role]
        profile = {field: str(data.get(field, "")).strip() for field in fields}
        salt = secrets.token_bytes(16)
        user_id = secrets.token_hex(12)
        try:
            with connect() as db:
                db.execute(
                    """INSERT INTO users
                       (id, username, username_normalized, role, name, profile_json, password_salt, password_hash, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (user_id, username, username.casefold(), role, name, json.dumps(profile),
                     salt, hash_password(password, salt), int(time.time())),
                )
        except sqlite3.IntegrityError:
            self.send_json(409, {"error": "That login ID is already in use."})
            return
        self.send_json(201, {"user": self.find_user(user_id)})

    def logout(self):
        token = self.cookie_token()
        if token:
            with connect() as db:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (hashlib.sha256(token.encode()).hexdigest(),))
        cookie = cookies.SimpleCookie()
        cookie["smartedu_session"] = ""
        cookie["smartedu_session"]["path"] = "/"
        cookie["smartedu_session"]["httponly"] = True
        cookie["smartedu_session"]["samesite"] = "Lax"
        cookie["smartedu_session"]["max-age"] = 0
        self.send_json(200, {"ok": True}, {"Set-Cookie": cookie["smartedu_session"].OutputString()})

    def do_DELETE(self):
        match = re.fullmatch(r"/api/accounts/([a-f0-9]{24})", urlparse(self.path).path)
        if not match:
            self.send_json(404, {"error": "Not found."})
            return
        with connect() as db:
            admin = self.current_user(db)
            if not admin or admin["role"] != "admin":
                self.send_json(403, {"error": "Administrator access is required."})
                return
            cursor = db.execute("DELETE FROM users WHERE id = ? AND role != 'admin'", (match.group(1),))
            if cursor.rowcount == 0:
                self.send_json(404, {"error": "Account not found."})
                return
        self.send_json(200, {"ok": True})

    def school_data(self, db, user):
        state = {
            key: {} if key in ("attendance", "teacherAttendance") else []
            for key in SCHOOL_DATA_COLLECTIONS
        }
        state.update({"students": [], "teachers": [], "principals": [], "parents": []})
        if user["role"] == "admin":
            collections = ADMIN_DATA_COLLECTIONS
        elif user["role"] == "principal":
            collections = PRINCIPAL_DATA_COLLECTIONS
        elif user["role"] == "teacher":
            collections = TEACHER_DATA_COLLECTIONS
        elif user["role"] == "parent":
            collections = PARENT_DATA_COLLECTIONS
        else:
            collections = STUDENT_DATA_COLLECTIONS
        placeholders = ",".join("?" for _ in collections)
        rows = db.execute(
            "SELECT collection, payload FROM school_data WHERE collection IN (" + placeholders + ")",
            collections,
        ).fetchall()
        for row in rows:
            if row["collection"] in state:
                state[row["collection"]] = json.loads(row["payload"])
        if user["role"] == "admin":
            students = db.execute("SELECT * FROM users WHERE role = 'student' ORDER BY name").fetchall()
            teachers = db.execute("SELECT * FROM users WHERE role = 'teacher' ORDER BY name").fetchall()
            principals = db.execute("SELECT * FROM users WHERE role = 'principal' ORDER BY name").fetchall()
            parents = db.execute("SELECT * FROM users WHERE role = 'parent' ORDER BY name").fetchall()
        elif user["role"] == "principal":
            students = db.execute("SELECT * FROM users WHERE role = 'student' ORDER BY name").fetchall()
            teachers = db.execute("SELECT * FROM users WHERE role = 'teacher' ORDER BY name").fetchall()
            principals = [user]
            parents = []
        elif user["role"] == "teacher":
            students = db.execute("SELECT * FROM users WHERE role = 'student' ORDER BY name").fetchall()
            teachers = [user]
            principals = []
            parents = []
        elif user["role"] == "parent":
            if user.get("account_role") == "student":
                students = db.execute(
                    "SELECT * FROM users WHERE id = ? AND role = 'student'",
                    (user["id"],),
                ).fetchall()
            else:
                students = db.execute(
                    """SELECT users.* FROM parent_students
                       JOIN users ON users.id = parent_students.student_id
                       WHERE parent_students.parent_id = ? ORDER BY users.name""",
                    (user["id"],),
                ).fetchall()
            child_ids = {row["id"] for row in students}
            child_classes = set()
            for child in students:
                class_name = json.loads(child["profile_json"] or "{}").get("cls", "").strip()
                if class_name:
                    child_classes.add(class_name.casefold())
            state["fees"] = [record for record in state["fees"] if record.get("student") in child_ids]
            state["marks"] = [record for record in state["marks"] if record.get("student") in child_ids]
            state["timetable"] = [
                record for record in state["timetable"]
                if str(record.get("cls", "")).strip().casefold() in child_classes
            ]
            state["attendance"] = {
                day: {student_id: status for student_id, status in attendance.items() if student_id in child_ids}
                for day, attendance in state["attendance"].items()
                if isinstance(attendance, dict)
                and any(student_id in child_ids for student_id in attendance)
            }
            teachers = []
            principals = []
            parents = [user]
        else:
            students = [user]
            teachers = []
            principals = []
            parents = []
            student_class = json.loads(user["profile_json"] or "{}").get("cls", "").casefold()
            state["fees"] = [record for record in state["fees"] if record.get("student") == user["id"]]
            state["marks"] = [record for record in state["marks"] if record.get("student") == user["id"]]
            state["timetable"] = [
                record for record in state["timetable"]
                if str(record.get("cls", "")).strip().casefold() == student_class
            ]
            state["attendance"] = {
                day: {user["id"]: attendance[user["id"]]}
                for day, attendance in state["attendance"].items()
                if isinstance(attendance, dict) and user["id"] in attendance
            }
        state["students"] = [public_user(row, db) for row in students]
        state["teachers"] = [public_user(row, db) for row in teachers]
        state["principals"] = [public_user(row, db) for row in principals]
        state["parents"] = [public_user(row, db) for row in parents]
        has_shared_data = any(state[key] for key in collections)
        return {"data": state, "has_shared_data": has_shared_data}

    def save_school_collections(self, db, data, collections):
        validated = {}
        for collection in collections:
            if collection not in data:
                continue
            value = data[collection]
            if collection in ("attendance", "teacherAttendance"):
                if (
                    not isinstance(value, dict)
                    or len(value) > 4000
                    or any(not isinstance(day, str) or not isinstance(records, dict) for day, records in value.items())
                ):
                    return False
            elif not isinstance(value, list) or len(value) > 20_000:
                return False
            elif any(not isinstance(record, dict) or not isinstance(record.get("id"), (str, int)) for record in value):
                return False
            validated[collection] = json.dumps(value, ensure_ascii=False)
        for collection, payload in validated.items():
            db.execute(
                """INSERT INTO school_data(collection, payload, updated_at) VALUES (?, ?, ?)
                   ON CONFLICT(collection) DO UPDATE SET payload = excluded.payload,
                   updated_at = excluded.updated_at""",
                (collection, payload, int(time.time())),
            )
        return True

    def import_school_data(self, request_data):
        data = request_data.get("data")
        if not isinstance(data, dict):
            self.send_json(400, {"error": "School data is missing or invalid."})
            return
        with connect() as db:
            user = self.current_user(db)
            if not user or user["role"] != "admin":
                self.send_json(403, {"error": "Only an administrator can import school data."})
                return
            placeholders = ",".join("?" for _ in ADMIN_DATA_COLLECTIONS)
            stored = db.execute(
                "SELECT payload FROM school_data WHERE collection IN (" + placeholders + ")",
                ADMIN_DATA_COLLECTIONS,
            ).fetchall()
            has_data = any(bool(json.loads(row["payload"])) for row in stored)
            if not has_data and not self.save_school_collections(db, data, ADMIN_DATA_COLLECTIONS):
                self.send_json(400, {"error": "School data has an invalid format or too many records."})
                return
            self.send_json(200, self.school_data(db, user))

    def do_PUT(self):
        path = urlparse(self.path).path
        if path == "/api/data":
            request_data = self.read_json()
            if request_data is None or not isinstance(request_data.get("data"), dict):
                self.send_json(400, {"error": "School data is missing or invalid."})
                return
            with connect() as db:
                user = self.current_user(db)
                if not user:
                    self.send_json(401, {"error": "Sign in to save school data."})
                    return
                if user["role"] == "admin":
                    collections = ADMIN_DATA_COLLECTIONS
                elif user["role"] == "teacher":
                    collections = ("marks", "attendance")
                else:
                    self.send_json(403, {"error": "Students cannot edit shared school records."})
                    return
                if not self.save_school_collections(db, request_data["data"], collections):
                    self.send_json(400, {"error": "School data has an invalid format or too many records."})
                    return
                self.send_json(200, {"ok": True})
            return
        match = re.fullmatch(r"/api/accounts/([a-f0-9]{24})", path)
        if not match:
            self.send_json(404, {"error": "Not found."})
            return
        data = self.read_json()
        if data is None:
            self.send_json(400, {"error": "Send a valid JSON request."})
            return
        with connect() as db:
            admin = self.current_user(db)
            if not admin or admin["role"] != "admin":
                self.send_json(403, {"error": "Administrator access is required."})
                return
            row = db.execute("SELECT * FROM users WHERE id = ?", (match.group(1),)).fetchone()
            if not row or row["role"] in ("admin", "parent"):
                self.send_json(404, {"error": "Account not found."})
                return
            username = str(data.get("user", "")).strip()
            name = str(data.get("name", "")).strip()
            password = data.get("pass", "")
            if not USERNAME_PATTERN.fullmatch(username) or not 2 <= len(name) <= 80:
                self.send_json(400, {"error": "Enter a valid name and login ID."})
                return
            if password and (not isinstance(password, str) or len(password) < 8 or len(password) > 128):
                self.send_json(400, {"error": "Use a password between 8 and 128 characters."})
                return
            fields = {
                "student": ("cls", "roll", "parent", "phone"),
                "teacher": ("subject", "qual", "phone"),
                "principal": ("qual", "phone"),
            }[row["role"]]
            profile = {field: str(data.get(field, "")).strip() for field in fields}
            salt = secrets.token_bytes(16) if password else row["password_salt"]
            password_hash = hash_password(password, salt) if password else row["password_hash"]
            try:
                db.execute(
                    """UPDATE users SET username = ?, username_normalized = ?, name = ?,
                       profile_json = ?, password_salt = ?, password_hash = ? WHERE id = ?""",
                    (username, username.casefold(), name, json.dumps(profile), salt, password_hash, row["id"]),
                )
            except sqlite3.IntegrityError:
                self.send_json(409, {"error": "That login ID is already in use."})
                return
            updated = db.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
            self.send_json(200, {"user": public_user(updated, db)})

    def translate_path(self, path):
        requested = unquote(urlparse(path).path).lstrip("/")
        target = (ROOT / requested).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            return str(ROOT / "__not_found__")
        return str(target)


if __name__ == "__main__":
    initialize()
    host = os.environ.get("SMARTEDU_HOST", "127.0.0.1")
    port = int(os.environ.get("SMARTEDU_PORT", "8000"))
    server = ThreadingHTTPServer((host, port), Handler)
    print("SmartEdu is running at http://%s:%s" % (host, port))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nSmartEdu server stopped.")
    finally:
        server.server_close()
