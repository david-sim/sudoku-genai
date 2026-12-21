"""AES-256-GCM token cipher contract tests (T-003, api/lib/crypto.py).

Deterministic, offline. Mirrors docs/ARCHITECTURE.md §5.1 /
TECHNICAL_SPEC §16.10.3.1 / REQ-083: encryption at rest, AAD row+type binding,
rotation via embedded key ids, fail-closed on every anomaly.
"""

from __future__ import annotations

import base64

import pytest

from lib.crypto import (
    BLOB_VERSION,
    KEY_BYTES,
    NONCE_BYTES,
    TokenCipher,
    TokenCryptoError,
    aad_for,
    generate_key_b64,
    hmac_sha256_hex,
    new_opaque_token,
    parse_key_b64,
    sha256_hex,
)

ROW_A = sha256_hex("session-cookie-A")
ROW_B = sha256_hex("session-cookie-B")


@pytest.fixture()
def keys() -> dict[str, bytes]:
    return {"v1": base64.b64decode(generate_key_b64())}


@pytest.fixture()
def cipher(keys: dict[str, bytes]) -> TokenCipher:
    return TokenCipher(keys, current_key_id="v1")


# --- round-trip & blob layout ---------------------------------------------------


def test_roundtrip_utf8(cipher: TokenCipher) -> None:
    aad = aad_for(row_hash=ROW_A, token_type="access_token")
    blob = cipher.encrypt("ya29.some-supabase-token", aad=aad)
    assert cipher.decrypt(blob, aad=aad) == "ya29.some-supabase-token"


def test_blob_self_describing(cipher: TokenCipher) -> None:
    aad = aad_for(row_hash=ROW_A, token_type="refresh_token")
    blob = cipher.encrypt("token", aad=aad)
    assert blob[0] == BLOB_VERSION
    kid_len = blob[1]
    assert blob[2 : 2 + kid_len].decode() == "v1"
    assert len(blob) >= 2 + kid_len + NONCE_BYTES + 16  # nonce + tag


def test_nonce_unique_per_encryption(cipher: TokenCipher) -> None:
    aad = aad_for(row_hash=ROW_A, token_type="access_token")
    e1 = cipher.encrypt("same", aad=aad)
    e2 = cipher.encrypt("same", aad=aad)
    assert e1 != e2  # fresh 96-bit nonce
    assert cipher.decrypt(e1, aad=aad) == cipher.decrypt(e2, aad=aad) == "same"


# --- AAD binding (REQ-083 §16.10.3.1) --------------------------------------------


def test_wrong_row_hash_rejected(cipher: TokenCipher) -> None:
    enc_aad = aad_for(row_hash=ROW_A, token_type="access_token")
    blob = cipher.encrypt("token", aad=enc_aad)
    with pytest.raises(TokenCryptoError):
        cipher.decrypt(blob, aad=aad_for(row_hash=ROW_B, token_type="access_token"))


def test_wrong_token_type_rejected(cipher: TokenCipher) -> None:
    enc_aad = aad_for(row_hash=ROW_A, token_type="access_token")
    blob = cipher.encrypt("token", aad=enc_aad)
    with pytest.raises(TokenCryptoError):
        cipher.decrypt(blob, aad=aad_for(row_hash=ROW_A, token_type="refresh_token"))


def test_unknown_token_type_rejected_on_aad_build() -> None:
    with pytest.raises(TokenCryptoError):
        aad_for(row_hash=ROW_A, token_type="session_cookie")


# --- integrity (fail-closed) ------------------------------------------------------


def test_tampered_ciphertext_rejected(cipher: TokenCipher) -> None:
    aad = aad_for(row_hash=ROW_A, token_type="access_token")
    blob = bytearray(cipher.encrypt("token", aad=aad))
    blob[-1] ^= 0x01  # flip one bit of the GCM tag
    with pytest.raises(TokenCryptoError):
        cipher.decrypt(bytes(blob), aad=aad)


def test_truncated_blob_rejected(cipher: TokenCipher) -> None:
    aad = aad_for(row_hash=ROW_A, token_type="access_token")
    blob = cipher.encrypt("token", aad=aad)
    with pytest.raises(TokenCryptoError):
        cipher.decrypt(blob[:6], aad=aad)


def test_unknown_version_rejected(cipher: TokenCipher) -> None:
    aad = aad_for(row_hash=ROW_A, token_type="access_token")
    blob = bytearray(cipher.encrypt("token", aad=aad))
    blob[0] = 0x02
    with pytest.raises(TokenCryptoError):
        cipher.decrypt(bytes(blob), aad=aad)


def test_empty_plaintext_refused(cipher: TokenCipher) -> None:
    with pytest.raises(TokenCryptoError):
        cipher.encrypt("", aad=aad_for(row_hash=ROW_A, token_type="access_token"))


def test_missing_aad_refused(cipher: TokenCipher) -> None:
    with pytest.raises(TokenCryptoError):
        cipher.encrypt("token", aad=b"")


# --- key rotation (§16.10.3.1) ------------------------------------------------------


def test_rotation_decrypts_old_and_new_keys(keys: dict[str, bytes]) -> None:
    old = TokenCipher(keys, current_key_id="v1")
    aad = aad_for(row_hash=ROW_A, token_type="access_token")
    legacy_blob = old.encrypt("old-token", aad=aad)

    rotated = dict(keys)
    rotated["v2"] = base64.b64decode(generate_key_b64())
    new = TokenCipher(rotated, current_key_id="v2")
    assert new.decrypt(legacy_blob, aad=aad) == "old-token"      # old key retained
    fresh = new.encrypt("new-token", aad=aad)
    assert fresh[2 : 2 + fresh[1]].decode() == "v2"
    with pytest.raises(TokenCryptoError):
        old.decrypt(fresh, aad=aad)                              # old ring can't read v2

    retired = TokenCipher({"v2": rotated["v2"]}, current_key_id="v2")
    with pytest.raises(TokenCryptoError):
        retired.decrypt(legacy_blob, aad=aad)                    # retired key -> fail closed


def test_cipher_rejects_bad_key_material() -> None:
    with pytest.raises(TokenCryptoError):
        TokenCipher({"v1": b"short"}, current_key_id="v1")
    with pytest.raises(TokenCryptoError):
        TokenCipher({"v1": b"0" * KEY_BYTES}, current_key_id="v2")
    with pytest.raises(TokenCryptoError):
        TokenCipher({}, current_key_id="v1")


# --- key helpers --------------------------------------------------------------------


def test_generate_key_roundtrip() -> None:
    material = parse_key_b64(generate_key_b64())
    assert len(material) == KEY_BYTES


@pytest.mark.parametrize("bad", ["", "   ", "not base64!!", "bm90MzJieXRlcw=="])
def test_parse_key_b64_rejects(bad: str) -> None:
    with pytest.raises(TokenCryptoError):
        parse_key_b64(bad)


def test_parse_key_b64_rejects_non_string() -> None:
    with pytest.raises(TokenCryptoError):
        parse_key_b64(b"bytes")  # type: ignore[arg-type]


# --- opaque identifiers / hashes (REQ-083) -------------------------------------------


def test_new_opaque_token_shape() -> None:
    a, b = new_opaque_token(), new_opaque_token()
    assert a != b
    assert 43 <= len(a) <= 48
    assert set(a) <= set(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    )
    assert "=" not in a  # base64url, padding stripped


def test_sha256_hex_known_vector() -> None:
    assert sha256_hex("abc") == (
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    )


def test_hmac_sha256_deterministic_and_keyed() -> None:
    msg = "203.0.113.9"
    h1 = hmac_sha256_hex(b"k" * 32, msg)
    assert h1 == hmac_sha256_hex(b"k" * 32, msg)
    assert h1 != hmac_sha256_hex(b"j" * 32, msg)
    assert len(h1) == 64
