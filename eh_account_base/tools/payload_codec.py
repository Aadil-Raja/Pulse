import base64
import binascii
import json
import zlib

_CODEC_VERSION_ZLIB_JSON = 0x01


class PayloadCodecError(ValueError):
    pass


class PayloadCorruptionError(PayloadCodecError):
    pass


class UnsupportedPayloadVersionError(PayloadCodecError):
    pass


def _reject_non_json_constant(value):
    raise ValueError("non-finite JSON constant: %s" % value)


def _binary_field_bytes(blob):
    if isinstance(blob, str):
        try:
            encoded = blob.encode('ascii')
        except UnicodeEncodeError as exc:
            raise PayloadCorruptionError(
                "payload base64 contains non-ASCII characters"
            ) from exc
        try:
            return base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise PayloadCorruptionError("payload base64 is invalid") from exc
    if isinstance(blob, memoryview):
        blob = blob.tobytes()
    if isinstance(blob, bytearray):
        blob = bytes(blob)
    if not isinstance(blob, bytes):
        raise PayloadCorruptionError(
            "payload must be bytes, bytearray, memoryview, or base64 text"
        )
    if not blob or blob[0] == _CODEC_VERSION_ZLIB_JSON:
        return blob

    base64_alphabet = (
        b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/='
    )
    if blob[0] not in base64_alphabet:
        return blob
    try:
        return base64.b64decode(blob, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise PayloadCorruptionError("payload base64 is invalid") from exc


def compress_payload(payload):
    if payload is None:
        return None
    body = json.dumps(payload, separators=(',', ':'), default=str).encode('utf-8')
    return bytes([_CODEC_VERSION_ZLIB_JSON]) + zlib.compress(body)


def decompress_payload(blob):
    if not blob:
        return None
    blob = _binary_field_bytes(blob)
    if not blob:
        return None
    version = blob[0]
    body = blob[1:]
    if version == _CODEC_VERSION_ZLIB_JSON:
        try:
            decoded = zlib.decompress(body).decode('utf-8')
            return json.loads(
                decoded,
                parse_constant=_reject_non_json_constant,
            )
        except (
            zlib.error,
            UnicodeDecodeError,
            json.JSONDecodeError,
            ValueError,
        ) as exc:
            raise PayloadCorruptionError(
                "payload body is not valid zlib-compressed JSON"
            ) from exc
    raise UnsupportedPayloadVersionError(
        f"unknown payload codec version: {version!r}"
    )
