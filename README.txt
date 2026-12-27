SmartEdu - School Management Portal

Requirements: Python 3.10 or later. No third-party packages are required.

Start the app from this folder:
  python server.py

Then visit http://127.0.0.1:8000 in your browser. Do not open index.html
directly: authentication requires the local server.

On the first run, the server creates an administrator account and prints its
one-time password in the terminal. The login ID is "admin". Set
SMARTEDU_ADMIN_PASSWORD before the first run to choose your own password.
The SQLite database is stored at data/smartedu.sqlite3 by default; set
SMARTEDU_DB_PATH to use a different location.

Sign in through the matching Admin, Teacher, Student, Principal, or Parent
portal. Students can create their own accounts from the Student portal.
Administrators create teacher, principal, and student accounts in the matching
sections. Parents sign in through the Parent portal using the student's existing
Login ID and password; each Parent sign-in is limited to that student and is
read-only. To view another student's information, use that student's login.
Use passwords with at least 8 characters. Passwords are stored as salted
PBKDF2 hashes in SQLite, and sign-in state uses an HttpOnly session cookie.

The portal has role-specific modules:
- Admin: students, teachers, teacher attendance, fees, examinations, academic performance, timetable, and notices. Admins cannot access student attendance.
- Teacher: student directory, student attendance, examinations, academic performance, timetable, and notices.
- Student: personal attendance, fees, examination results, academic performance, class timetable, and notices.
- Principal: view-only school oversight, including student and teacher attendance, records, fees, exams, academic performance, timetable, and notices. Principals cannot manage accounts or edit school data.
- Parent: view-only information for the student whose credentials were used, including attendance, fees, results, academic performance, class timetable, and notices. No separate Parent account is needed.
Each role also gets its own dashboard and quick links.
The Academic Performance report summarizes assessment averages, pass rates,
student results, and subject averages using only the marks visible to that role.

Accounts and school records are stored in the same SQLite database, so use the
same server address (http://127.0.0.1:8000) from Chrome and the VS Code browser
to see shared data. On the first administrator sign-in, existing school records
in that browser are imported if the shared database is empty. Refresh another
browser after changes to load the latest shared records.

This server is intended for local development; production use requires HTTPS,
backups, and a deployment-grade server configuration.
