# -*- coding: utf-8 -*-
"""
把 build/icons/icon-<size>.png 打包成 Windows 多尺寸 build/icon.ico。
- 16~128：32 位 BMP（DIB + 全 0 AND 掩码，靠 alpha 通道透明），兼容性最好
- 256：PNG 压缩条目（Vista+ 标准做法）
用法：python tools/make_ico.py
"""
import io
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.environ.get('ICONS_DIR') or os.path.join(ROOT, 'build', 'icons')
OUT = os.environ.get('ICO_OUT') or os.path.join(ROOT, 'build', 'icon.ico')
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def read_png(path):
    d = open(path, 'rb').read()
    assert d[:8] == b'\x89PNG\r\n\x1a\n', path
    pos, idat = 8, b''
    w = h = bd = ct = il = None
    while pos < len(d):
        ln, typ = struct.unpack('>I4s', d[pos:pos + 8])
        body = d[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if typ == b'IHDR':
            w, h, bd, ct, _, _, il = struct.unpack('>IIBBBBB', body)
        elif typ == b'IDAT':
            idat += body
    assert bd == 8 and ct == 6 and il == 0, (path, bd, ct, il)
    raw = zlib.decompress(idat)
    ch = 4
    stride = w * ch
    out = bytearray()
    prev = bytearray(stride)
    p = 0
    for _ in range(h):
        f = raw[p]
        p += 1
        line = bytearray(raw[p:p + stride])
        p += stride
        if f == 1:
            for i in range(ch, stride):
                line[i] = (line[i] + line[i - ch]) & 255
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif f == 3:
            for i in range(stride):
                a = line[i - ch] if i >= ch else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 255
        elif f == 4:
            for i in range(stride):
                a = line[i - ch] if i >= ch else 0
                b = prev[i]
                c = prev[i - ch] if i >= ch else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 255
        out += line
        prev = line
    return w, h, bytes(out)


def bmp_entry(w, h, rgba):
    # BITMAPINFOHEADER：高度写 2*h（XOR + AND 两张图）
    hdr = struct.pack('<IiiHHIIiiII', 40, w, h * 2, 1, 32, 0, 0, 0, 0, 0, 0)
    xor = bytearray()
    for y in range(h - 1, -1, -1):          # 自下而上
        row = rgba[y * w * 4:(y + 1) * w * 4]
        for x in range(w):
            r, g, b, a = row[x * 4:x * 4 + 4]
            # 32bpp 用 alpha 通道表达透明，RGB 做预乘没意义；保持直通即可
            xor += bytes((b, g, r, a))
    mask_stride = ((w + 31) // 32) * 4
    and_mask = bytes(mask_stride * h)       # 全 0：不透明由 alpha 决定
    return hdr + bytes(xor) + and_mask


def main():
    entries = []
    for s in SIZES:
        path = os.path.join(ICONS, 'icon-%d.png' % s)
        w, h, rgba = read_png(path)
        assert w == s and h == s, (path, w, h)
        if s >= 256:
            data = open(path, 'rb').read()
        else:
            data = bmp_entry(w, h, rgba)
        entries.append((w, h, data))
    n = len(entries)
    offset = 6 + 16 * n
    out = bytearray(struct.pack('<HHH', 0, 1, n))
    blobs = bytearray()
    for w, h, data in entries:
        out += struct.pack('<BBBBHHII', 0 if w >= 256 else w, 0 if h >= 256 else h, 0, 0, 1, 32, len(data), offset)
        blobs += data
        offset += len(data)
    out += blobs
    open(OUT, 'wb').write(out)
    print('wrote', OUT, len(out), 'bytes;', ', '.join('%d:%d' % (w, len(d)) for w, h, d in entries))


if __name__ == '__main__':
    main()
