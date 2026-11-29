"""ECDSA signature decoding for local issuer wallet consent."""
N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141
RECOVER = '0x'+'00'*19+'01'


def _require(value, msg):
    if not value:
        raise ValueError(msg)


def _ecdsa_bytes(sig):
    if len(sig)==64:  # ERC-2098 packs v into the high bit of s.
        vs=int.from_bytes(sig[32:],'big')
        r=int.from_bytes(sig[:32],'big')
        s=vs & ((1<<255)-1)
        v=27+(vs>>255)
    elif len(sig)==65:
        r=int.from_bytes(sig[:32],'big')
        s=int.from_bytes(sig[32:64],'big')
        v=sig[64]
        if v in (0,1):
            v+=27
    else:
        raise ValueError('EOA signatures must contain 64 or 65 bytes')
    _require(0<r<N and 0<s<=N//2 and v in (27,28),'Invalid ECDSA signature encoding')
    return ''.join(f'{n:064x}' for n in (v,r,s))
