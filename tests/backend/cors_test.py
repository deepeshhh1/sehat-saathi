import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from fastapi.testclient import TestClient
from backend.app.main import app

client = TestClient(app)

origins = [
    'http://127.0.0.1:5500',
    'http://localhost:5500',
    'http://127.0.0.1:4173',
    'http://localhost:4173'
]

for origin in origins:
    # Test OPTIONS preflight for /api/auth/login
    r_options = client.options('/api/auth/login', headers={
        'Origin': origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, authorization'
    })
    print(f'OPTIONS {origin} -> status: {r_options.status_code}, allow_origin: {r_options.headers.get("access-control-allow-origin")}')
    assert r_options.status_code == 200, f'OPTIONS failed for {origin}: {r_options.status_code} {r_options.text}'
    assert r_options.headers.get('access-control-allow-origin') == origin

    # Test POST login from origin for Ramesh (Patient)
    r_post_patient = client.post('/api/auth/login', 
        headers={'Origin': origin, 'Content-Type': 'application/json'},
        json={'email': 'ramesh@sehatsaathi.demo', 'password': 'SehatSaathi2026!'}
    )
    assert r_post_patient.status_code == 200, f'POST failed for {origin}'
    assert r_post_patient.headers.get('access-control-allow-origin') == origin
    assert r_post_patient.json().get('user', {}).get('role') == 'PATIENT'
    print(f'POST Patient {origin} -> status: {r_post_patient.status_code}, role: {r_post_patient.json().get("user", {}).get("role")}')

    # Test POST login from origin for Doctor
    r_post_doctor = client.post('/api/auth/login', 
        headers={'Origin': origin, 'Content-Type': 'application/json'},
        json={'email': 'doctor@sehatsaathi.demo', 'password': 'SehatSaathi2026!'}
    )
    assert r_post_doctor.status_code == 200, f'POST doctor failed for {origin}'
    assert r_post_doctor.headers.get('access-control-allow-origin') == origin
    assert r_post_doctor.json().get('user', {}).get('role') == 'DOCTOR'
    print(f'POST Doctor {origin} -> status: {r_post_doctor.status_code}, role: {r_post_doctor.json().get("user", {}).get("role")}')

print('\nALL CORS PREFLIGHT & POST CHECKS PASSED!')
