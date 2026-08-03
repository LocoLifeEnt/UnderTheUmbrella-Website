#!/usr/bin/env python
"""Live EVS staging auth/outbox verifier.

Creates a disposable confirmed Supabase Auth user, verifies the profile trigger,
portal boundary, and outbox column privileges, then removes all test rows. API
keys, passwords, access tokens, and customer contents are never printed.
"""
from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

PROJECT_REF = os.environ.get("SUPABASE_PROJECT_REF", "wrxxxqekxiaseqwxcdyr")
SUPABASE_URL = f"https://{PROJECT_REF}.supabase.co"
FUNCTION_URL = f"{SUPABASE_URL}/functions/v1/create-evs-checkout-intent"
CLI = os.environ.get(
    "SUPABASE_CLI",
    r"C:\Users\charl\AppData\Local\npm-cache\_npx\b96a6bd565c470ce\node_modules\@supabase\cli-windows-x64\bin\supabase.exe",
)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def request_json(
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    body: dict | None = None,
    expected: tuple[int, ...] = (200,),
) -> tuple[int, object]:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read().decode("utf-8")
            payload = json.loads(raw) if raw else None
            status = response.status
    except urllib.error.HTTPError as error:
        status = error.code
        raw = error.read().decode("utf-8")
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = {"error": "non-json response"}
    require(status in expected, f"Unexpected HTTP {status} for {method} {urllib.parse.urlparse(url).path}")
    return status, payload


def load_project_keys() -> tuple[str, str]:
    process = subprocess.run(
        [CLI, "projects", "api-keys", "--project-ref", PROJECT_REF, "--output", "json"],
        check=True,
        capture_output=True,
        text=True,
    )
    records = json.loads(process.stdout)

    def key_for(*types: str) -> str:
        for record in records:
            if record.get("type") in types or record.get("name") in types:
                value = record.get("api_key") or record.get("key") or record.get("value")
                if value:
                    return value
        raise RuntimeError(f"Supabase API key type unavailable: {types}")

    return key_for("publishable", "anon"), key_for("secret", "service_role")


def headers(api_key: str, bearer: str | None = None) -> dict[str, str]:
    return {
        "Content-Type": "application/json",
        "apikey": api_key,
        "Authorization": f"Bearer {bearer or api_key}",
    }


def rest_url(table: str, query: str) -> str:
    return f"{SUPABASE_URL}/rest/v1/{table}?{query}"


def main() -> int:
    publishable_key, service_key = load_project_keys()
    probe_id = uuid.uuid4().hex
    email = f"evs-launch-auth-probe-{probe_id}@example.com"
    password = f"Evs!{secrets.token_urlsafe(24)}9a"
    auth_user_id: str | None = None
    customer_id: str | None = None
    cleanup = {"customer_removed": False, "auth_user_removed": False, "residual_customer_rows": None}

    try:
        _, created = request_json(
            "POST",
            f"{SUPABASE_URL}/auth/v1/admin/users",
            headers=headers(service_key),
            body={
                "email": email,
                "password": password,
                "email_confirm": True,
                "user_metadata": {
                    "display_name": "EVS Launch Auth Probe",
                    "marketing_opt_in": False,
                    "launch_probe": True,
                },
            },
        )
        require(isinstance(created, dict) and created.get("id"), "Auth admin create returned no user ID")
        auth_user_id = str(created["id"])

        _, signed_in = request_json(
            "POST",
            f"{SUPABASE_URL}/auth/v1/token?grant_type=password",
            headers={"Content-Type": "application/json", "apikey": publishable_key},
            body={"email": email, "password": password},
        )
        require(isinstance(signed_in, dict) and signed_in.get("access_token"), "Password sign-in returned no access token")
        access_token = str(signed_in["access_token"])
        user_headers = headers(publishable_key, access_token)

        _, portal = request_json(
            "POST",
            FUNCTION_URL,
            headers=user_headers,
            body={"action": "portal_me"},
        )
        require(isinstance(portal, dict), "Portal response was not an object")
        require(portal.get("user", {}).get("email") == email, "Portal returned the wrong auth user")
        customer_id = str(portal.get("customer", {}).get("id") or "")
        require(customer_id, "Signup trigger did not create a customer portal profile")
        require(portal.get("customer", {}).get("marketingOptIn") is False, "Marketing consent default was not false")

        safe_email_status, _ = request_json(
            "GET",
            rest_url("evs_email_jobs", "select=id,status&limit=1"),
            headers=user_headers,
        )
        private_email_status, _ = request_json(
            "GET",
            rest_url("evs_email_jobs", "select=id,body_text&limit=1"),
            headers=user_headers,
            expected=(401, 403),
        )
        safe_calendar_status, _ = request_json(
            "GET",
            rest_url("evs_calendar_jobs", "select=id,status,event_start&limit=1"),
            headers=user_headers,
        )
        private_calendar_status, _ = request_json(
            "GET",
            rest_url("evs_calendar_jobs", "select=id,calendar_id&limit=1"),
            headers=user_headers,
            expected=(401, 403),
        )
        _, event_outbox = request_json(
            "GET",
            rest_url("event_outbox", "select=id,status&limit=1"),
            headers=user_headers,
        )
        require(event_outbox == [], "Customer role could read BOTTI/event outbox rows")

        report = {
            "status": "pass",
            "auth": {
                "disposable_user_created": True,
                "email_confirmed_for_test": bool(created.get("email_confirmed_at")),
                "password_sign_in": True,
                "portal_profile_trigger": True,
                "marketing_opt_in_default_false": True,
            },
            "portal": {
                "authenticated_edge_access": True,
                "project_count": len(portal.get("projects", [])),
                "receipt_count": len(portal.get("receipts", [])),
                "sensitive_tokens_returned": any(
                    key in portal for key in ("access_token", "refresh_token", "guestToken", "provider_message_id")
                ),
            },
            "outbox": {
                "email_safe_columns_http": safe_email_status,
                "email_private_columns_http": private_email_status,
                "calendar_safe_columns_http": safe_calendar_status,
                "calendar_private_columns_http": private_calendar_status,
                "event_outbox_rows_visible_to_customer": 0,
            },
            "side_effects": {
                "payments": 0,
                "email_sends": 0,
                "calendar_events": 0,
            },
        }
    finally:
        service_headers = headers(service_key)
        encoded_email = urllib.parse.quote(email, safe="")
        delete_status, _ = request_json(
            "DELETE",
            rest_url("customers", f"email=eq.{encoded_email}"),
            headers={**service_headers, "Prefer": "return=minimal"},
            expected=(200, 204),
        )
        cleanup["customer_removed"] = delete_status in (200, 204)
        if auth_user_id:
            auth_delete_status, _ = request_json(
                "DELETE",
                f"{SUPABASE_URL}/auth/v1/admin/users/{auth_user_id}",
                headers=service_headers,
                expected=(200, 204, 404),
            )
            cleanup["auth_user_removed"] = auth_delete_status in (200, 204, 404)
        _, residual = request_json(
            "GET",
            rest_url("customers", f"select=id&email=eq.{encoded_email}"),
            headers=service_headers,
        )
        cleanup["residual_customer_rows"] = len(residual) if isinstance(residual, list) else -1

    report["cleanup"] = cleanup
    require(cleanup["customer_removed"], "Disposable customer cleanup failed")
    require(cleanup["auth_user_removed"], "Disposable auth user cleanup failed")
    require(cleanup["residual_customer_rows"] == 0, "Disposable customer row remains after cleanup")
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({"status": "fail", "error": str(error)}, indent=2), file=sys.stderr)
        raise SystemExit(1)
