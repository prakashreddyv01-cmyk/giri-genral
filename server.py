#!/usr/bin/env python3
"""
QuickBill Backend Server
Zero-dependency Python 3 + SQLite REST API & static file server.
Runs on http://localhost:8000
"""

import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import socket
import sqlite3
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "quickbill.db")
PORT = int(os.environ.get("PORT", "8000"))

STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/styles.css": "styles.css",
    "/app.js": "app.js",
}


def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 10000;")
    return conn


def get_lan_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ips.add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127."):
                ips.add(ip)
    except Exception:
        pass
    return sorted(ips)


def init_db():
    conn = get_db()
    conn.execute("PRAGMA journal_mode = WAL;")
    with conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                salt TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS settings (
                user_id INTEGER PRIMARY KEY,
                shop_name TEXT NOT NULL DEFAULT 'My Shop',
                tagline TEXT NOT NULL DEFAULT '',
                phone TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL DEFAULT '',
                address TEXT NOT NULL DEFAULT '',
                tax_id TEXT NOT NULL DEFAULT '',
                payment_info TEXT NOT NULL DEFAULT '',
                currency TEXT NOT NULL DEFAULT '₹',
                prefix TEXT NOT NULL DEFAULT '',
                footer TEXT NOT NULL DEFAULT '',
                next_seq INTEGER NOT NULL DEFAULT 1,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS products (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                unit TEXT NOT NULL DEFAULT 'pcs',
                price REAL NOT NULL DEFAULT 0,
                tax REAL NOT NULL DEFAULT 0,
                code TEXT NOT NULL DEFAULT '',
                dealer_name TEXT NOT NULL DEFAULT '',
                dealer_phone TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS bills (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                invoice_number TEXT NOT NULL,
                date TEXT NOT NULL,
                payment_mode TEXT NOT NULL DEFAULT 'Cash',
                customer_name TEXT NOT NULL DEFAULT 'Walk-in Customer',
                customer_phone TEXT NOT NULL DEFAULT '',
                customer_address TEXT NOT NULL DEFAULT '',
                customer_tax_id TEXT NOT NULL DEFAULT '',
                items_json TEXT NOT NULL,
                discount_value REAL NOT NULL DEFAULT 0,
                discount_type TEXT NOT NULL DEFAULT 'percent',
                round_off INTEGER NOT NULL DEFAULT 1,
                split_gst INTEGER NOT NULL DEFAULT 1,
                show_words INTEGER NOT NULL DEFAULT 1,
                show_qr_on_bill INTEGER NOT NULL DEFAULT 1,
                upi_id TEXT NOT NULL DEFAULT '',
                split_json TEXT,
                amount_paid REAL NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                totals_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )
    conn.close()


def hash_password(password: str, salt_hex: str | None = None):
    if not salt_hex:
        salt_hex = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120_000)
    return dk.hex(), salt_hex


def verify_password(password: str, stored_hash: str, salt_hex: str) -> bool:
    computed, _ = hash_password(password, salt_hex)
    return hmac.compare_digest(computed, stored_hash)


def row_to_settings(row):
    if not row:
        return {
            "shopName": "My Shop",
            "tagline": "",
            "phone": "",
            "email": "",
            "address": "",
            "taxId": "",
            "paymentInfo": "",
            "currency": "₹",
            "prefix": "",
            "footer": "",
        }, 1
    return (
        {
            "shopName": row["shop_name"],
            "tagline": row["tagline"],
            "phone": row["phone"],
            "email": row["email"],
            "address": row["address"],
            "taxId": row["tax_id"],
            "paymentInfo": row["payment_info"],
            "currency": row["currency"],
            "prefix": row["prefix"],
            "footer": row["footer"],
        },
        int(row["next_seq"] or 1),
    )


def row_to_product(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "unit": row["unit"],
        "price": row["price"],
        "tax": row["tax"],
        "code": row["code"],
        "dealerName": row["dealer_name"],
        "dealerPhone": row["dealer_phone"],
    }


def row_to_bill(row):
    return {
        "id": row["id"],
        "invoiceNumber": row["invoice_number"],
        "date": row["date"],
        "paymentMode": row["payment_mode"],
        "customerName": row["customer_name"],
        "customerPhone": row["customer_phone"],
        "customerAddress": row["customer_address"],
        "customerTaxId": row["customer_tax_id"],
        "items": json.loads(row["items_json"] or "[]"),
        "discountValue": row["discount_value"],
        "discountType": row["discount_type"],
        "roundOff": bool(row["round_off"]),
        "splitGst": bool(row["split_gst"]),
        "showWords": bool(row["show_words"]),
        "showQrOnBill": bool(row["show_qr_on_bill"]),
        "upiId": row["upi_id"],
        "split": json.loads(row["split_json"]) if row["split_json"] else None,
        "amountPaid": row["amount_paid"],
        "notes": row["notes"],
        "totals": json.loads(row["totals_json"] or "{}"),
        "createdAt": row["created_at"],
    }


class QuickBillHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print(f"[QuickBill] {self.address_string()} - {fmt % args}")

    def send_json(self, code: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw) if raw else {}

    def get_auth_user(self, conn):
        auth_header = self.headers.get("Authorization") or ""
        if not auth_header.startswith("Bearer "):
            return None, None
        token = auth_header[7:].strip()
        if not token:
            return None, None
        row = conn.execute(
            """
            SELECT u.id, u.username
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
        if not row:
            return None, None
        return row, token

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()

    def serve_static(self, path: str):
        filename = STATIC_FILES.get(path)
        if not filename:
            self.send_json(404, {"error": "Not found"})
            return
        full_path = os.path.join(BASE_DIR, filename)
        if not os.path.isfile(full_path):
            self.send_json(404, {"error": "File missing"})
            return
        ctype, _ = mimetypes.guess_type(full_path)
        if full_path.endswith(".js"):
            ctype = "application/javascript; charset=utf-8"
        elif full_path.endswith(".css"):
            ctype = "text/css; charset=utf-8"
        elif full_path.endswith(".html"):
            ctype = "text/html; charset=utf-8"
        with open(full_path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if not path.startswith("/api/"):
            return self.serve_static(path)

        if path == "/api/health":
            return self.send_json(200, {"status": "ok", "database": os.path.basename(DB_PATH)})

        conn = get_db()
        try:
            user, _ = self.get_auth_user(conn)
            if not user:
                return self.send_json(401, {"error": "Not authenticated"})

            if path == "/api/me":
                return self.send_json(200, {"username": user["username"]})

            if path == "/api/version":
                b_stat = conn.execute(
                    "SELECT COUNT(*) AS cnt, COALESCE(MAX(created_at), 0) AS mx FROM bills WHERE user_id = ?",
                    (user["id"],),
                ).fetchone()
                p_stat = conn.execute(
                    "SELECT COUNT(*) AS cnt, COALESCE(MAX(created_at), 0) AS mx FROM products WHERE user_id = ?",
                    (user["id"],),
                ).fetchone()
                s_row = conn.execute(
                    "SELECT shop_name, next_seq, payment_info FROM settings WHERE user_id = ?",
                    (user["id"],),
                ).fetchone()
                paid_sum = conn.execute(
                    "SELECT COALESCE(SUM(amount_paid), 0) AS s FROM bills WHERE user_id = ?",
                    (user["id"],),
                ).fetchone()
                version = f"{b_stat['cnt']}:{b_stat['mx']}:{round(float(paid_sum['s']), 2)}:{p_stat['cnt']}:{p_stat['mx']}:{s_row['next_seq'] if s_row else 1}:{s_row['shop_name'] if s_row else ''}:{s_row['payment_info'] if s_row else ''}"
                return self.send_json(200, {"version": version})

            if path == "/api/state":
                s_row = conn.execute("SELECT * FROM settings WHERE user_id = ?", (user["id"],)).fetchone()
                settings_obj, next_seq = row_to_settings(s_row)
                p_rows = conn.execute(
                    "SELECT * FROM products WHERE user_id = ? ORDER BY created_at ASC", (user["id"],)
                ).fetchall()
                b_rows = conn.execute(
                    "SELECT * FROM bills WHERE user_id = ? ORDER BY created_at DESC", (user["id"],)
                ).fetchall()
                return self.send_json(
                    200,
                    {
                        "username": user["username"],
                        "settings": settings_obj,
                        "nextSeq": next_seq,
                        "products": [row_to_product(r) for r in p_rows],
                        "bills": [row_to_bill(r) for r in b_rows],
                    },
                )

            return self.send_json(404, {"error": "Endpoint not found"})
        finally:
            conn.close()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            data = self.read_json()
        except json.JSONDecodeError:
            return self.send_json(400, {"error": "Invalid JSON body"})

        conn = get_db()
        try:
            if path == "/api/signup":
                username = str(data.get("username", ""))
                password = str(data.get("password", ""))
                shop_name = str(data.get("shopName", "")).strip() or username
                if not username or not password:
                    return self.send_json(400, {"error": "Username and password are required."})
                existing = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
                if existing:
                    return self.send_json(409, {"error": "That username already exists. Switch to Login or choose another name."})
                pw_hash, salt = hash_password(password)
                now = int(time.time() * 1000)
                token = secrets.token_urlsafe(32)
                with conn:
                    cur = conn.execute(
                        "INSERT INTO users (username, password_hash, salt, created_at) VALUES (?, ?, ?, ?)",
                        (username, pw_hash, salt, now),
                    )
                    uid = cur.lastrowid
                    conn.execute(
                        "INSERT INTO settings (user_id, shop_name, currency, next_seq) VALUES (?, ?, '₹', 1)",
                        (uid, shop_name),
                    )
                    conn.execute(
                        "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                        (token, uid, now),
                    )
                return self.send_json(201, {"token": token, "username": username})

            if path == "/api/login":
                username = str(data.get("username", ""))
                password = str(data.get("password", ""))
                if not username or not password:
                    return self.send_json(400, {"error": "Username and password are required."})
                user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
                if not user:
                    return self.send_json(404, {"error": "Profile not found. Click 'Create Profile' to register this username."})
                if not verify_password(password, user["password_hash"], user["salt"]):
                    return self.send_json(401, {"error": "Incorrect password for this profile."})
                token = secrets.token_urlsafe(32)
                with conn:
                    conn.execute(
                        "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                        (token, user["id"], int(time.time() * 1000)),
                    )
                return self.send_json(200, {"token": token, "username": user["username"]})

            # Authenticated endpoints
            user, token = self.get_auth_user(conn)
            if not user:
                return self.send_json(401, {"error": "Not authenticated"})

            if path == "/api/logout":
                with conn:
                    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                return self.send_json(200, {"ok": True})

            if path == "/api/change-password":
                new_pw = str(data.get("password", ""))
                if not new_pw:
                    return self.send_json(400, {"error": "Password cannot be empty."})
                pw_hash, salt = hash_password(new_pw)
                with conn:
                    conn.execute(
                        "UPDATE users SET password_hash = ?, salt = ? WHERE id = ?",
                        (pw_hash, salt, user["id"]),
                    )
                return self.send_json(200, {"ok": True})

            if path == "/api/products":
                pid = str(data.get("id") or secrets.token_hex(8))
                now = int(time.time() * 1000)
                with conn:
                    conn.execute(
                        """
                        INSERT INTO products (id, user_id, name, unit, price, tax, code, dealer_name, dealer_phone, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            user["id"],
                            str(data.get("name", "")).strip(),
                            str(data.get("unit", "pcs")),
                            float(data.get("price") or 0),
                            float(data.get("tax") or 0),
                            str(data.get("code", "")).strip(),
                            str(data.get("dealerName", "")).strip(),
                            str(data.get("dealerPhone", "")).strip(),
                            now,
                        ),
                    )
                row = conn.execute("SELECT * FROM products WHERE id = ? AND user_id = ?", (pid, user["id"])).fetchone()
                return self.send_json(201, {"product": row_to_product(row)})

            if path == "/api/bills":
                bid = str(data.get("id") or secrets.token_hex(8))
                now = int(data.get("createdAt") or int(time.time() * 1000))
                with conn:
                    conn.execute(
                        """
                        INSERT INTO bills (
                            id, user_id, invoice_number, date, payment_mode,
                            customer_name, customer_phone, customer_address, customer_tax_id,
                            items_json, discount_value, discount_type,
                            round_off, split_gst, show_words, show_qr_on_bill,
                            upi_id, split_json, amount_paid, notes, totals_json, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            bid,
                            user["id"],
                            str(data.get("invoiceNumber", "")),
                            str(data.get("date", "")),
                            str(data.get("paymentMode", "Cash")),
                            str(data.get("customerName", "Walk-in Customer")),
                            str(data.get("customerPhone", "")),
                            str(data.get("customerAddress", "")),
                            str(data.get("customerTaxId", "")),
                            json.dumps(data.get("items") or []),
                            float(data.get("discountValue") or 0),
                            str(data.get("discountType", "percent")),
                            1 if data.get("roundOff", True) else 0,
                            1 if data.get("splitGst", True) else 0,
                            1 if data.get("showWords", True) else 0,
                            1 if data.get("showQrOnBill", True) else 0,
                            str(data.get("upiId", "")),
                            json.dumps(data["split"]) if data.get("split") else None,
                            float(data.get("amountPaid") or 0),
                            str(data.get("notes", "")),
                            json.dumps(data.get("totals") or {}),
                            now,
                        ),
                    )
                    conn.execute(
                        "UPDATE settings SET next_seq = next_seq + 1 WHERE user_id = ?",
                        (user["id"],),
                    )
                seq_row = conn.execute("SELECT next_seq FROM settings WHERE user_id = ?", (user["id"],)).fetchone()
                b_row = conn.execute("SELECT * FROM bills WHERE id = ? AND user_id = ?", (bid, user["id"])).fetchone()
                return self.send_json(201, {"bill": row_to_bill(b_row), "nextSeq": int(seq_row["next_seq"])})

            if path == "/api/import":
                s = data.get("settings")
                prods = data.get("products")
                bls = data.get("bills")
                seq = int(data.get("nextSeq") or 1)
                with conn:
                    if isinstance(s, dict):
                        conn.execute(
                            """
                            INSERT INTO settings (user_id, shop_name, tagline, phone, email, address, tax_id, payment_info, currency, prefix, footer, next_seq)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT(user_id) DO UPDATE SET
                                shop_name=excluded.shop_name, tagline=excluded.tagline, phone=excluded.phone,
                                email=excluded.email, address=excluded.address, tax_id=excluded.tax_id,
                                payment_info=excluded.payment_info, currency=excluded.currency,
                                prefix=excluded.prefix, footer=excluded.footer, next_seq=excluded.next_seq
                            """,
                            (
                                user["id"],
                                str(s.get("shopName", "My Shop")),
                                str(s.get("tagline", "")),
                                str(s.get("phone", "")),
                                str(s.get("email", "")),
                                str(s.get("address", "")),
                                str(s.get("taxId", "")),
                                str(s.get("paymentInfo", "")),
                                str(s.get("currency", "₹")),
                                str(s.get("prefix", "")),
                                str(s.get("footer", "")),
                                max(1, seq),
                            ),
                        )
                    if isinstance(prods, list):
                        conn.execute("DELETE FROM products WHERE user_id = ?", (user["id"],))
                        for p in prods:
                            conn.execute(
                                """
                                INSERT OR REPLACE INTO products (id, user_id, name, unit, price, tax, code, dealer_name, dealer_phone, created_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    str(p.get("id") or secrets.token_hex(8)),
                                    user["id"],
                                    str(p.get("name", "")),
                                    str(p.get("unit", "pcs")),
                                    float(p.get("price") or 0),
                                    float(p.get("tax") or 0),
                                    str(p.get("code", "")),
                                    str(p.get("dealerName", "")),
                                    str(p.get("dealerPhone", "")),
                                    int(time.time() * 1000),
                                ),
                            )
                    if isinstance(bls, list):
                        conn.execute("DELETE FROM bills WHERE user_id = ?", (user["id"],))
                        for b in bls:
                            conn.execute(
                                """
                                INSERT OR REPLACE INTO bills (
                                    id, user_id, invoice_number, date, payment_mode,
                                    customer_name, customer_phone, customer_address, customer_tax_id,
                                    items_json, discount_value, discount_type,
                                    round_off, split_gst, show_words, show_qr_on_bill,
                                    upi_id, split_json, amount_paid, notes, totals_json, created_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    str(b.get("id") or secrets.token_hex(8)),
                                    user["id"],
                                    str(b.get("invoiceNumber", "")),
                                    str(b.get("date", "")),
                                    str(b.get("paymentMode", "Cash")),
                                    str(b.get("customerName", "Walk-in Customer")),
                                    str(b.get("customerPhone", "")),
                                    str(b.get("customerAddress", "")),
                                    str(b.get("customerTaxId", "")),
                                    json.dumps(b.get("items") or []),
                                    float(b.get("discountValue") or 0),
                                    str(b.get("discountType", "percent")),
                                    1 if b.get("roundOff", True) else 0,
                                    1 if b.get("splitGst", True) else 0,
                                    1 if b.get("showWords", True) else 0,
                                    1 if b.get("showQrOnBill", True) else 0,
                                    str(b.get("upiId", "")),
                                    json.dumps(b["split"]) if b.get("split") else None,
                                    float(b.get("amountPaid") or 0),
                                    str(b.get("notes", "")),
                                    json.dumps(b.get("totals") or {}),
                                    int(b.get("createdAt") or int(time.time() * 1000)),
                                ),
                            )
                return self.send_json(200, {"ok": True})

            return self.send_json(404, {"error": "Endpoint not found"})
        finally:
            conn.close()

    def do_PUT(self):
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            data = self.read_json()
        except json.JSONDecodeError:
            return self.send_json(400, {"error": "Invalid JSON body"})

        conn = get_db()
        try:
            user, _ = self.get_auth_user(conn)
            if not user:
                return self.send_json(401, {"error": "Not authenticated"})

            if path == "/api/settings":
                with conn:
                    conn.execute(
                        """
                        INSERT INTO settings (user_id, shop_name, tagline, phone, email, address, tax_id, payment_info, currency, prefix, footer, next_seq)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                        ON CONFLICT(user_id) DO UPDATE SET
                            shop_name=excluded.shop_name,
                            tagline=excluded.tagline,
                            phone=excluded.phone,
                            email=excluded.email,
                            address=excluded.address,
                            tax_id=excluded.tax_id,
                            payment_info=excluded.payment_info,
                            currency=excluded.currency,
                            prefix=excluded.prefix,
                            footer=excluded.footer
                        """,
                        (
                            user["id"],
                            str(data.get("shopName", "My Shop")).strip() or "My Shop",
                            str(data.get("tagline", "")).strip(),
                            str(data.get("phone", "")).strip(),
                            str(data.get("email", "")).strip(),
                            str(data.get("address", "")).strip(),
                            str(data.get("taxId", "")).strip(),
                            str(data.get("paymentInfo", "")).strip(),
                            str(data.get("currency", "₹")),
                            str(data.get("prefix", "")),
                            str(data.get("footer", "")).strip(),
                        ),
                    )
                s_row = conn.execute("SELECT * FROM settings WHERE user_id = ?", (user["id"],)).fetchone()
                settings_obj, next_seq = row_to_settings(s_row)
                return self.send_json(200, {"settings": settings_obj, "nextSeq": next_seq})

            if path.startswith("/api/products/"):
                pid = unquote(path[len("/api/products/"):])
                with conn:
                    cur = conn.execute(
                        """
                        UPDATE products
                        SET name = ?, unit = ?, price = ?, tax = ?, code = ?, dealer_name = ?, dealer_phone = ?
                        WHERE id = ? AND user_id = ?
                        """,
                        (
                            str(data.get("name", "")).strip(),
                            str(data.get("unit", "pcs")),
                            float(data.get("price") or 0),
                            float(data.get("tax") or 0),
                            str(data.get("code", "")).strip(),
                            str(data.get("dealerName", "")).strip(),
                            str(data.get("dealerPhone", "")).strip(),
                            pid,
                            user["id"],
                        ),
                    )
                    if cur.rowcount == 0:
                        return self.send_json(404, {"error": "Product not found"})
                row = conn.execute("SELECT * FROM products WHERE id = ? AND user_id = ?", (pid, user["id"])).fetchone()
                return self.send_json(200, {"product": row_to_product(row)})

            if path.startswith("/api/bills/"):
                bid = unquote(path[len("/api/bills/"):])
                with conn:
                    cur = conn.execute(
                        """
                        UPDATE bills SET
                            invoice_number = ?, date = ?, payment_mode = ?,
                            customer_name = ?, customer_phone = ?, customer_address = ?, customer_tax_id = ?,
                            items_json = ?, discount_value = ?, discount_type = ?,
                            round_off = ?, split_gst = ?, show_words = ?, show_qr_on_bill = ?,
                            upi_id = ?, split_json = ?, amount_paid = ?, notes = ?, totals_json = ?
                        WHERE id = ? AND user_id = ?
                        """,
                        (
                            str(data.get("invoiceNumber", "")),
                            str(data.get("date", "")),
                            str(data.get("paymentMode", "Cash")),
                            str(data.get("customerName", "Walk-in Customer")),
                            str(data.get("customerPhone", "")),
                            str(data.get("customerAddress", "")),
                            str(data.get("customerTaxId", "")),
                            json.dumps(data.get("items") or []),
                            float(data.get("discountValue") or 0),
                            str(data.get("discountType", "percent")),
                            1 if data.get("roundOff", True) else 0,
                            1 if data.get("splitGst", True) else 0,
                            1 if data.get("showWords", True) else 0,
                            1 if data.get("showQrOnBill", True) else 0,
                            str(data.get("upiId", "")),
                            json.dumps(data["split"]) if data.get("split") else None,
                            float(data.get("amountPaid") or 0),
                            str(data.get("notes", "")),
                            json.dumps(data.get("totals") or {}),
                            bid,
                            user["id"],
                        ),
                    )
                    if cur.rowcount == 0:
                        return self.send_json(404, {"error": "Bill not found"})
                b_row = conn.execute("SELECT * FROM bills WHERE id = ? AND user_id = ?", (bid, user["id"])).fetchone()
                return self.send_json(200, {"bill": row_to_bill(b_row)})

            return self.send_json(404, {"error": "Endpoint not found"})
        finally:
            conn.close()

    def do_DELETE(self):
        parsed = urlparse(self.path)
        path = parsed.path

        conn = get_db()
        try:
            user, _ = self.get_auth_user(conn)
            if not user:
                return self.send_json(401, {"error": "Not authenticated"})

            if path.startswith("/api/products/"):
                pid = unquote(path[len("/api/products/"):])
                with conn:
                    conn.execute("DELETE FROM products WHERE id = ? AND user_id = ?", (pid, user["id"]))
                return self.send_json(200, {"ok": True})

            if path.startswith("/api/bills/"):
                bid = unquote(path[len("/api/bills/"):])
                with conn:
                    conn.execute("DELETE FROM bills WHERE id = ? AND user_id = ?", (bid, user["id"]))
                return self.send_json(200, {"ok": True})

            return self.send_json(404, {"error": "Endpoint not found"})
        finally:
            conn.close()


if __name__ == "__main__":
    init_db()
    host = os.environ.get("HOST", "0.0.0.0")
    server = ThreadingHTTPServer((host, PORT), QuickBillHandler)
    print(f"QuickBill multi-device backend running!")
    print(f"  This PC:        http://localhost:{PORT}")
    for ip in get_lan_ips():
        print(f"  Other devices:  http://{ip}:{PORT}  (same Wi-Fi / hotspot)")
    print(f"  SQLite DB:      {DB_PATH} (WAL concurrent mode enabled)")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server...")
        server.server_close()
