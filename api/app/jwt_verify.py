"""Supabase access-token (JWT) verification against the project JWKS.

REQ-041/REQ-083: nothing from a token is trusted until signature, issuer,
audience, expiry, key algorithm and role have been validated **server-side**.
Implemented directly on ``cryptography`` (already a T-003 dependency) instead of
adding a JWT library: the approved design forbids new dependencies without a
material/external gate (AGENTS.md / ARCHITECTURE §6.4).

Fail-closed contract (:class:`TokenVerificationError` carries a machine token
only — never the token, claims or key material):

* compact JWS with exactly three base64url segments,
* ``alg`` allowlist: RS256 and ES256 (``none``/HMAC/other curves rejected).
  ES256 was added because Supabase rotated its JWKS signing key from RSA to
  ECDSA P-256 (T-065 live vendor verification),
* ``kid`` must resolve to a usable key whose type matches the token ``alg``
  (alg/key-type confusion is rejected fail-closed),
* ``iss``/``aud``/``role``/``sub`` exact match, ``exp``/``nbf`` honoured,
* the signature must verify over the raw ``header.payload`` bytes: RSA
  PKCS1v15-SHA256, or ECDSA P-256-SHA256 with the JWS raw ``r||s`` (64 bytes)
  re-encoded to DER before handing it to ``cryptography``.

SA-09 (T-036) adds :func:`verify_provider_id_token` for the Google ``id_token``
returned by the TLS-trusted Supabase GoTrue exchange: issuer/audience/exp/nbf/
sub are re-verified server-side (signature only when a JWKS is supplied — no
live vendor fetch is introduced), and the verified ``sub`` is what the auth
flow binds the session to.
"""

from __future__ import annotations

import base64
import json
import time
from dataclasses import dataclass
from typing import Any, Iterable, Mapping

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, utils
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicNumbers
from cryptography.exceptions import InvalidSignature

# RS256 and ES256: Supabase rotated its signing key from RSA to ECDSA P-256,
# so both are accepted (T-065). Key-type selection below is strictly bound to
# the token's ``alg`` to prevent alg/key-type confusion.
ALLOWED_ALGORITHMS = frozenset({"RS256", "ES256"})
UUID_RE_CHARS = set("0123456789abcdefABCDEF-")


class TokenVerificationError(Exception):
    """Rejected token. ``reason`` is a machine token; never echoes input."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class VerifiedClaims:
    subject: str
    role: str
    expires_at: int
    issued_at: int | None
    email: str | None
    claims: Mapping[str, Any]


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def decode_unverified(token: str) -> tuple[dict, dict]:
    """Split + decode header/claims *without* trusting them (structure only)."""
    if not isinstance(token, str) or not token:
        raise TokenVerificationError("empty_token")
    parts = token.split(".")
    if len(parts) != 3 or not all(parts):
        raise TokenVerificationError("malformed_token")
    try:
        header = json.loads(_b64url_decode(parts[0]))
        claims = json.loads(_b64url_decode(parts[1]))
    except Exception:
        raise TokenVerificationError("malformed_encoding") from None
    if not isinstance(header, dict) or not isinstance(claims, dict):
        raise TokenVerificationError("malformed_claims")
    return header, claims


def _rsa_public_key(jwk: Mapping[str, Any]):
    if jwk.get("kty") != "RSA":
        raise TokenVerificationError("unsupported_key_type")
    modulus, exponent = jwk.get("n"), jwk.get("e")
    if not isinstance(modulus, str) or not isinstance(exponent, str):
        raise TokenVerificationError("incomplete_jwk")
    try:
        numbers = RSAPublicNumbers(
            int.from_bytes(_b64url_decode(exponent), "big"),
            int.from_bytes(_b64url_decode(modulus), "big"),
        )
        return numbers.public_key()
    except TokenVerificationError:
        raise
    except Exception:
        raise TokenVerificationError("invalid_jwk") from None


def _ec_public_key(jwk: Mapping[str, Any]):
    """Build an EC P-256 public key from a JWK (ES256, T-065)."""
    if jwk.get("kty") != "EC" or jwk.get("crv") != "P-256":
        raise TokenVerificationError("unsupported_key_type")
    x, y = jwk.get("x"), jwk.get("y")
    if not isinstance(x, str) or not isinstance(y, str):
        raise TokenVerificationError("incomplete_jwk")
    try:
        nums = ec.EllipticCurvePublicNumbers(
            int.from_bytes(_b64url_decode(x), "big"),
            int.from_bytes(_b64url_decode(y), "big"),
            ec.SECP256R1(),
        )
        return nums.public_key()
    except TokenVerificationError:
        raise
    except Exception:
        raise TokenVerificationError("invalid_jwk") from None


def _public_key(jwk: Mapping[str, Any], alg: str):
    """Resolve the verification key strictly matching ``alg``.

    A token signed ``RS256`` can never be verified with an EC key and vice
    versa: the JWK key type is bound to the header algorithm (alg/key-type
    confusion defense).
    """
    if alg == "RS256":
        return _rsa_public_key(jwk)
    if alg == "ES256":
        return _ec_public_key(jwk)
    raise TokenVerificationError("unsupported_alg")


def _verify_signature(public_key, alg: str, signing_input: bytes, signature: bytes) -> None:
    """Dispatch signature verification on ``alg``.

    JWT ES256 signatures are the raw ``r || s`` concatenation (32 + 32 bytes
    for P-256), while ``cryptography`` verifies DER-encoded ECDSA; convert
    before calling ``verify``.
    """
    if alg == "RS256":
        public_key.verify(signature, signing_input, _RS256_PKCS1v15(), hashes.SHA256())
    elif alg == "ES256":
        if len(signature) != 64:
            raise TokenVerificationError("malformed_signature")
        r = int.from_bytes(signature[:32], "big")
        s = int.from_bytes(signature[32:], "big")
        der = utils.encode_dss_signature(r, s)
        public_key.verify(der, signing_input, ec.ECDSA(hashes.SHA256()))
    else:
        raise TokenVerificationError("unsupported_alg")


def _select_key(jwks: Iterable[Mapping[str, Any]], kid: str | None) -> Mapping[str, Any]:
    keys = [k for k in (jwks or []) if isinstance(k, Mapping)]
    if not keys:
        raise TokenVerificationError("no_jwk_available")
    if kid:
        for key in keys:
            if key.get("kid") == kid and key.get("use", "sig") == "sig":
                return key
        raise TokenVerificationError("unknown_kid")
    if len(keys) == 1:
        return keys[0]
    raise TokenVerificationError("kid_required")


def verify_access_token(
    token: str,
    *,
    jwks: Iterable[Mapping[str, Any]],
    issuer: str,
    audience: str,
    now: int | None = None,
    required_role: str = "authenticated",
    leeway_seconds: int = 0,
) -> VerifiedClaims:
    """Verify a Supabase access token; return its claims or raise fail-closed."""
    header, claims = decode_unverified(token)
    alg = header.get("alg")
    if alg not in ALLOWED_ALGORITHMS:
        raise TokenVerificationError("unsupported_alg")
    key = _select_key(jwks, header.get("kid") if isinstance(header.get("kid"), str) else None)

    try:
        signing_input, signature = token.encode("ascii").rsplit(b".", 1)
        _verify_signature(
            _public_key(key, alg),
            alg,
            signing_input,
            _b64url_decode(signature.decode("ascii")),
        )
    except InvalidSignature:
        raise TokenVerificationError("signature_failed") from None
    except (ValueError, TypeError):
        raise TokenVerificationError("malformed_signature") from None
    except TokenVerificationError:
        raise

    moment = int(now if now is not None else time.time())
    iss = claims.get("iss")
    if iss != issuer:
        raise TokenVerificationError("issuer_mismatch")
    aud = claims.get("aud")
    if isinstance(aud, str):
        aud_ok = aud == audience
    elif isinstance(aud, list):
        aud_ok = audience in aud
    else:
        aud_ok = False
    if not aud_ok:
        raise TokenVerificationError("audience_mismatch")

    role = claims.get("role")
    if role != required_role:
        raise TokenVerificationError("role_mismatch")

    sub = claims.get("sub")
    if (
        not isinstance(sub, str)
        or len(sub) != 36
        or not set(sub) <= UUID_RE_CHARS
        or sub.count("-") != 4
    ):
        raise TokenVerificationError("invalid_subject")

    exp = claims.get("exp")
    if not isinstance(exp, (int, float)) or moment >= int(exp) + leeway_seconds:
        raise TokenVerificationError("expired")
    nbf = claims.get("nbf")
    if isinstance(nbf, (int, float)) and moment < int(nbf) - leeway_seconds:
        raise TokenVerificationError("not_yet_valid")
    iat = claims.get("iat")

    email = claims.get("email")
    return VerifiedClaims(
        subject=sub,
        role=str(role),
        expires_at=int(exp),
        issued_at=int(iat) if isinstance(iat, (int, float)) else None,
        email=email if isinstance(email, str) else None,
        claims=claims,
    )


def _normalise_iss(value: str) -> str:
    """Issuer comparison that tolerates a trailing slash (§ OIDC guidance)."""
    trimmed = value.strip()
    while trimmed.endswith("/"):
        trimmed = trimmed[:-1]
    return trimmed


def verify_provider_id_token(
    token: str,
    *,
    issuer: str,
    audience: str,
    now: int | None = None,
    leeway_seconds: int = 0,
    jwks: Iterable[Mapping[str, Any]] | None = None,
) -> VerifiedClaims:
    """Re-verify a provider ``id_token`` from the TLS-trusted exchange (SA-09).

    The token arrives ONLY from Supabase GoTrue over HTTPS — never from a
    browser — so no outbound key fetch is introduced. Still fail-closed on
    structure and claims:

    * ``alg`` must be in ``ALLOWED_ALGORITHMS`` (RS256 or ES256),
    * ``iss`` must equal ``issuer`` (trailing-slash tolerant),
    * ``aud`` (string or list) must contain ``audience``,
    * ``exp`` required and honoured (+leeway), ``nbf`` honoured when present,
    * ``sub`` must be a non-empty, length-bounded string,
    * a ``nonce`` claim is rejected: this flow never sends one, so its presence
      means the token was minted for a different flow,
    * the signature is checked **when** a ``jwks`` is supplied (optional:
      offline environments may not have provider keys cached), using the same
      alg-bound key selection/verification helpers as ``verify_access_token``
      (Google id_tokens are RS256 in practice; ES256 works if a provider ever
      rotates its keys).

    ``reason`` strings are machine tokens only — never the token or claims.
    """
    header, claims = decode_unverified(token)
    alg = header.get("alg")
    if alg not in ALLOWED_ALGORITHMS:
        raise TokenVerificationError("unsupported_alg")

    moment = int(now if now is not None else time.time())

    iss = claims.get("iss")
    if not isinstance(iss, str) or _normalise_iss(iss) != _normalise_iss(issuer):
        raise TokenVerificationError("issuer_mismatch")

    aud = claims.get("aud")
    if isinstance(aud, str):
        aud_ok = aud == audience
    elif isinstance(aud, list):
        aud_ok = audience in aud
    else:
        aud_ok = False
    if not aud_ok:
        raise TokenVerificationError("audience_mismatch")

    if "nonce" in claims:
        raise TokenVerificationError("unexpected_nonce")

    exp = claims.get("exp")
    if not isinstance(exp, (int, float)) or moment >= int(exp) + leeway_seconds:
        raise TokenVerificationError("expired")
    nbf = claims.get("nbf")
    if isinstance(nbf, (int, float)) and moment < int(nbf) - leeway_seconds:
        raise TokenVerificationError("not_yet_valid")

    sub = claims.get("sub")
    if not isinstance(sub, str) or not sub or len(sub) > 255:
        raise TokenVerificationError("invalid_subject")

    if jwks is not None:
        key = _select_key(
            jwks, header.get("kid") if isinstance(header.get("kid"), str) else None
        )
        try:
            signing_input, signature = token.encode("ascii").rsplit(b".", 1)
            _verify_signature(
                _public_key(key, alg),
                alg,
                signing_input,
                _b64url_decode(signature.decode("ascii")),
            )
        except InvalidSignature:
            raise TokenVerificationError("signature_failed") from None
        except (ValueError, TypeError):
            raise TokenVerificationError("malformed_signature") from None
        except TokenVerificationError:
            raise

    iat = claims.get("iat")
    email = claims.get("email")
    return VerifiedClaims(
        subject=sub,
        role=str(claims.get("role") or ""),
        expires_at=int(exp),
        issued_at=int(iat) if isinstance(iat, (int, float)) else None,
        email=email if isinstance(email, str) else None,
        claims=claims,
    )


def _RS256_PKCS1v15():
    return padding.PKCS1v15()


def encode_rs256_for_tests(
    claims: Mapping[str, Any], *, private_key, kid: str
) -> str:  # pragma: no cover - test helper, kept out of coverage
    """Sign a token with ``private_key`` (used by the offline test key ring)."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding

    header = {"alg": "RS256", "typ": "JWT", "kid": kid}
    body = {
        "header": _b64url_encode(
            json.dumps(header, separators=(",", ":")).encode("ascii")
        ),
        "claims": _b64url_encode(
            json.dumps(dict(claims), separators=(",", ":"), default=str).encode("ascii")
        ),
    }
    signing_input = f"{body['header']}.{body['claims']}".encode("ascii")
    signature = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    return f"{body['header']}.{body['claims']}.{_b64url_encode(signature)}"


def jwk_from_public_key(public_key, *, kid: str) -> dict:
    """Build the JWK dict for a generated RSA key (test key ring / docs)."""
    numbers = public_key.public_numbers()
    byte_len = (numbers.n.bit_length() + 7) // 8
    return {
        "kty": "RSA",
        "kid": kid,
        "use": "sig",
        "alg": "RS256",
        "n": _b64url_encode(numbers.n.to_bytes(byte_len, "big")),
        "e": _b64url_encode(numbers.e.to_bytes((numbers.e.bit_length() + 7) // 8, "big")),
    }
