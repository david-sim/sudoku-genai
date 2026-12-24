"""T-065: ES256 (ECDSA P-256) support in app.jwt_verify.

Supabase rotated its JWKS signing key from RS256 to ES256. These tests are
self-contained and deterministic: keys are generated in-process, tokens are
signed locally (no network, no fake_supabase.py changes). They pin:

* ES256 success (raw r||s 64-byte JWS signature re-encoded to DER),
* fail-closed rejections: wrong-key/tampered signature, truncated raw
  signature, unknown kid, expired-free happy path via explicit ``now``,
* alg/key-type confusion defense (RS256 header + EC JWK and ES256 header +
  RSA JWK both rejected with ``unsupported_key_type``),
* RS256 unchanged (regression), and
* :func:`verify_provider_id_token` routed through the same alg-aware helpers.
"""

from __future__ import annotations

import json
import uuid

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, rsa, utils as dsa_utils

from app.jwt_verify import (
    ALLOWED_ALGORITHMS,
    TokenVerificationError,
    VerifiedClaims,
    _b64url_encode,
    encode_rs256_for_tests,
    jwk_from_public_key,
    verify_access_token,
    verify_provider_id_token,
)

ISSUER = "https://test-ref.supabase.co/auth/v1"
AUDIENCE = "authenticated"
SUBJECT = "2f4a3b6c-1d2e-4f50-9a8b-7c6d5e4f3a2b"
EC_KID = "es256-k1"
RSA_KID = "rs256-k1"
NOW = 1_800_000_000  # fixed epoch second; every test passes now= explicitly


def access_claims(**overrides) -> dict:
    claims = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "role": "authenticated",
        "sub": SUBJECT,
        "exp": NOW + 3600,
        "iat": NOW,
    }
    claims.update(overrides)
    return claims


def ec_jwk(public_key, kid: str = EC_KID) -> dict:
    nums = public_key.public_numbers()
    return {
        "kty": "EC",
        "crv": "P-256",
        "use": "sig",
        "kid": kid,
        "x": _b64url_encode(nums.x.to_bytes(32, "big")),
        "y": _b64url_encode(nums.y.to_bytes(32, "big")),
    }


def es256_token(
    claims: dict,
    private_key,
    *,
    kid: str = EC_KID,
    alg: str = "ES256",
    signature: bytes | None = None,
) -> str:
    """JWS with the raw ``r || s`` (64-byte) signature form (RFC 7515 §4.1.4)."""
    header = {"alg": alg, "typ": "JWT", "kid": kid}
    h = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("ascii"))
    c = _b64url_encode(json.dumps(dict(claims), separators=(",", ":")).encode("ascii"))
    signing_input = f"{h}.{c}".encode("ascii")
    if signature is None:
        der = private_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
        r, s = dsa_utils.decode_dss_signature(der)
        signature = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return f"{h}.{c}.{_b64url_encode(signature)}"


def verify_es256(token: str, jwks, **kwargs) -> VerifiedClaims:
    kwargs.setdefault("now", NOW)
    return verify_access_token(
        token, jwks=jwks, issuer=ISSUER, audience=AUDIENCE, **kwargs
    )


@pytest.fixture(scope="session")
def ec_key():
    return ec.generate_private_key(ec.SECP256R1())


@pytest.fixture(scope="session")
def ec_key_other():
    return ec.generate_private_key(ec.SECP256R1())


@pytest.fixture(scope="session")
def rsa_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


# ---------------------------------------------------------------- allowlist

def test_allowed_algorithms_contains_rs256_and_es256():
    assert ALLOWED_ALGORITHMS == frozenset({"RS256", "ES256"})


# ---------------------------------------------------------------- ES256 happy path

def test_es256_token_verified(ec_key):
    result = verify_es256(es256_token(access_claims(), ec_key), [ec_jwk(ec_key.public_key())])
    assert isinstance(result, VerifiedClaims)
    assert result.subject == SUBJECT
    assert result.role == "authenticated"
    assert result.expires_at == NOW + 3600
    assert result.issued_at == NOW


def test_es256_uuid_subject_shape(ec_key):
    # sanity: the pinned subject is a real UUID (verify enforces the shape)
    assert str(uuid.UUID(SUBJECT)) == SUBJECT


# ---------------------------------------------------------------- ES256 fail-closed

def test_es256_signature_from_wrong_key_rejected(ec_key, ec_key_other):
    # valid raw r||s mathematically, but signed by a different key: InvalidSignature
    token = es256_token(access_claims(), ec_key_other)
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(token, [ec_jwk(ec_key.public_key())])
    assert excinfo.value.reason == "signature_failed"


def test_es256_tampered_payload_rejected(ec_key):
    token = es256_token(access_claims(), ec_key)
    header_b64, _, sig_b64 = token.split(".")
    tampered_claims = access_claims(role="anon", sub="0" * 36)
    c = _b64url_encode(json.dumps(tampered_claims, separators=(",", ":")).encode("ascii"))
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(f"{header_b64}.{c}.{sig_b64}", [ec_jwk(ec_key.public_key())])
    assert excinfo.value.reason == "signature_failed"


def test_es256_truncated_raw_signature_malformed(ec_key):
    token = es256_token(access_claims(), ec_key)
    header_b64, claims_b64, _ = token.split(".")
    short = b"\x01" * 63  # not 64 bytes: raw r||s form violated
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(
            f"{header_b64}.{claims_b64}.{_b64url_encode(short)}",
            [ec_jwk(ec_key.public_key())],
        )
    assert excinfo.value.reason == "malformed_signature"


def test_es256_unknown_kid_rejected(ec_key):
    token = es256_token(access_claims(), ec_key)
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(token, [ec_jwk(ec_key.public_key(), kid="another-kid")])
    assert excinfo.value.reason == "unknown_kid"


def test_es256_wrong_curve_rejected(ec_key):
    token = es256_token(access_claims(), ec_key)
    jwk = ec_jwk(ec_key.public_key())
    jwk["crv"] = "secp384r1"
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(token, [jwk])
    assert excinfo.value.reason == "unsupported_key_type"


# ---------------------------------------------------------------- alg / key-type confusion

def test_rs256_header_with_ec_key_rejected(ec_key):
    # Header claims RS256 but the kid resolves to an EC JWK: key-type binding
    # must reject before any signature math happens.
    token = es256_token(access_claims(), ec_key, alg="RS256")
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(token, [ec_jwk(ec_key.public_key())])
    assert excinfo.value.reason == "unsupported_key_type"


def test_es256_header_with_rsa_key_rejected(rsa_key, ec_key):
    token = es256_token(access_claims(), ec_key, kid=RSA_KID)
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(token, [jwk_from_public_key(rsa_key.public_key(), kid=RSA_KID)])
    assert excinfo.value.reason == "unsupported_key_type"


@pytest.mark.parametrize("alg", ["HS256", "none", "ES384", "RS512"])
def test_algs_outside_allowlist_rejected(alg, ec_key):
    token = es256_token(access_claims(), ec_key, alg=alg)
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_es256(token, [ec_jwk(ec_key.public_key())])
    assert excinfo.value.reason == "unsupported_alg"


# ---------------------------------------------------------------- RS256 regression

def test_rs256_still_verified(rsa_key):
    token = encode_rs256_for_tests(access_claims(), private_key=rsa_key, kid=RSA_KID)
    result = verify_es256(token, [jwk_from_public_key(rsa_key.public_key(), kid=RSA_KID)])
    assert result.subject == SUBJECT
    assert result.role == "authenticated"


# ------------------------------------------------- verify_provider_id_token helpers

def test_provider_id_token_es256_with_jwks_verified(ec_key):
    claims = {"iss": ISSUER, "aud": "client-123", "sub": "provider-user-1", "exp": NOW + 600}
    token = es256_token(claims, ec_key)
    result = verify_provider_id_token(
        token,
        issuer=ISSUER,
        audience="client-123",
        now=NOW,
        jwks=[ec_jwk(ec_key.public_key())],
    )
    assert result.subject == "provider-user-1"


def test_provider_id_token_alg_key_confusion_rejected(ec_key):
    claims = {"iss": ISSUER, "aud": "client-123", "sub": "provider-user-1", "exp": NOW + 600}
    token = es256_token(claims, ec_key, alg="RS256")
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_provider_id_token(
            token,
            issuer=ISSUER,
            audience="client-123",
            now=NOW,
            jwks=[ec_jwk(ec_key.public_key())],
        )
    assert excinfo.value.reason == "unsupported_key_type"


def test_provider_id_token_es256_wrong_key_rejected(ec_key, ec_key_other):
    claims = {"iss": ISSUER, "aud": "client-123", "sub": "provider-user-1", "exp": NOW + 600}
    token = es256_token(claims, ec_key_other)
    with pytest.raises(TokenVerificationError) as excinfo:
        verify_provider_id_token(
            token,
            issuer=ISSUER,
            audience="client-123",
            now=NOW,
            jwks=[ec_jwk(ec_key.public_key())],
        )
    assert excinfo.value.reason == "signature_failed"
