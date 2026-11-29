"""Ethereum Keccak-256 (Keccak-f[1600], legacy domain suffix 0x01)."""
from functools import lru_cache

_MASK = (1 << 64) - 1
_ROUNDS = (
    0x1, 0x8082, 0x800000000000808A, 0x8000000080008000,
    0x808B, 0x80000001, 0x8000000080008081, 0x8000000000008009,
    0x8A, 0x88, 0x80008009, 0x8000000A,
    0x8000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x800A, 0x800000008000000A,
    0x8000000080008081, 0x8000000000008080, 0x80000001, 0x8000000080008008,
)
# Lane index is x + 5*y.
_ROTATIONS = (
    0, 1, 62, 28, 27,
    36, 44, 6, 55, 20,
    3, 10, 43, 25, 39,
    41, 45, 15, 21, 8,
    18, 2, 61, 56, 14,
)


def _rotate(word, amount):
    return ((word << amount) | (word >> (64 - amount))) & _MASK


def _permute(lanes):
    for rc in _ROUNDS:
        columns = [lanes[x] ^ lanes[x+5] ^ lanes[x+10] ^ lanes[x+15] ^ lanes[x+20]
                   for x in range(5)]
        mixed = [0] * 25
        for y in range(5):
            for x in range(5):
                i = x + 5*y
                delta = columns[(x-1) % 5] ^ _rotate(columns[(x+1) % 5], 1)
                mixed[y + 5*((2*x + 3*y) % 5)] = _rotate(lanes[i] ^ delta, _ROTATIONS[i])
        for row in range(0, 25, 5):
            for x in range(5):
                lanes[row+x] = mixed[row+x] ^ (~mixed[row+(x+1) % 5] & mixed[row+(x+2) % 5])
        lanes[0] ^= rc


def keccak256(data: bytes) -> bytes:
    rate = 136
    padded = bytearray(data)
    padded.extend(bytes(rate - len(data) % rate))
    padded[len(data)] = 1
    padded[-1] |= 0x80
    lanes = [0] * 25
    for offset in range(0, len(padded), rate):
        for i in range(rate // 8):
            start = offset + 8*i
            lanes[i] ^= int.from_bytes(padded[start:start+8], 'little')
        _permute(lanes)
    return b''.join(word.to_bytes(8, 'little') for word in lanes[:4])


@lru_cache(maxsize=128)
def selector(signature: str) -> str:
    return keccak256(signature.encode('ascii'))[:4].hex()
