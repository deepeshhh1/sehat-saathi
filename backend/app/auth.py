import os
from pathlib import Path
from dotenv import load_dotenv
from datetime import datetime, timedelta, timezone
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from passlib.context import CryptContext
from sqlalchemy.orm import Session
from .database import get_db
from .models import User

load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)
SECRET = os.getenv("SEHAT_SAATHI_SECRET_KEY", "local-development-only-change-me")
ALGORITHM = "HS256"; bearer = HTTPBearer(auto_error=False); passwords = CryptContext(schemes=["bcrypt"], deprecated="auto")
def hash_password(value): return passwords.hash(value)
def verify_password(value, hashed): return passwords.verify(value, hashed)
def issue(user): return jwt.encode({"sub":user.id,"role":user.role,"exp":datetime.now(timezone.utc)+timedelta(hours=8)}, SECRET, algorithm=ALGORITHM)
def current_user(credentials: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)):
    if not credentials: raise HTTPException(status_code=401, detail="Authentication required")
    try: subject=jwt.decode(credentials.credentials, SECRET, algorithms=[ALGORITHM])["sub"]
    except jwt.PyJWTError: raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
    user=db.get(User,subject)
    if not user or not user.is_active: raise HTTPException(status_code=401, detail="Inactive session")
    return user
def require_roles(*roles):
    def check(user=Depends(current_user)):
        if user.role not in roles: raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have access to this resource.")
        return user
    return check
