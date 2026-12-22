# A pretend Android phone for mtp.py: answers MTP on a socket in place of the cable, over a real folder.
#   python3 test/fake-phone.py SOCKET FOLDER      FAKE_US: microseconds per question   FAKE_MBS: its writing speed
#   FAKE_FULL: bytes it has room for   FAKE_UNPLUG: cut the cable after so many bytes of songs
import os, socket, struct, sys, time
where, root = sys.argv[1:3]
US, MBS, FULL, UNPLUG = (float(os.environ.get(k, d)) for k, d in (('FAKE_US', 0), ('FAKE_MBS', 1000), ('FAKE_FULL', 1e15), ('FAKE_UNPLUG', 1e15)))
STORE, ROOT = 0x10001, 0xFFFFFFFF
paths = {}
def handle(p):
    for h, q in paths.items():
        if q == p: return h
    paths[len(paths) + 1] = p
    return len(paths)
def string(s): return b'\0' if not s else bytes([len(s.encode('utf-16-le')) // 2 + 1]) + (s + '\0').encode('utf-16-le')
def cut(d, at): n = d[at] * 2; return d[at + 1:at + 1 + n].decode('utf-16-le').rstrip('\0'), at + 1 + n
def numbers(l): return struct.pack('<%dI' % (len(l) + 1), len(l), *l)
received = 0
os.path.exists(where) and os.unlink(where)
server = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET); server.bind(where); server.listen(1)
print('ready', flush=True)
while True:
    s, _ = server.accept()
    opened, new = False, None
    def packet():
        while True:
            d = s.recv(1 << 17)
            if d != b'\0': return d             # the empty packet, which a socket can't send
    def data(sink=None):
        global received
        d = packet(); size, kind, op, n = struct.unpack_from('<IHHI', d); assert kind == 2 and len(d) <= 1024, 'the first packet of data'
        body, got = bytearray(), len(d)
        (sink or body.extend)(d[12:])
        while got < size:
            d = packet(); got += len(d); assert d, 'short'
            (sink or body.extend)(d)
            if sink:
                received += len(d); time.sleep(len(d) / MBS / 1e6)
                if received > UNPLUG: raise ConnectionError('unplugged')
        assert got == size, 'too much data'
        if size % 1024 == 0:
            z = s.recv(10); assert z == b'\0', 'no empty packet at the end'
        return bytes(body)
    try:
        while True:
            d = packet()
            if not d: break
            size, kind, op, n = struct.unpack_from('<IHHI', d); assert kind == 1 and size == len(d)
            a = struct.unpack_from('<%dI' % ((size - 12) // 4), d, 12)
            time.sleep(US / 1e6)
            back, answer, out = None, 0x2001, ()
            if op == 0x1002: opened = True; assert n == 0
            elif not opened: answer = 0x2003
            elif op == 0x1003: opened = False
            elif op == 0x1004: back = numbers([STORE] if os.path.isdir(root) else [])
            elif op == 0x1005: back = struct.pack('<HHHQQI', 3, 2, 0, 256 * 10**9, 50 * 10**9, 0) + string('Internal shared storage') + string('')
            elif op == 0x1007:
                p = root if a[2] == ROOT else paths[a[2]]
                back = numbers([handle(os.path.join(p, x)) for x in sorted(os.listdir(p))])
            elif op == 0x100C:
                d = data(); kind, size = struct.unpack_from('<4xH2xI', d); name, _ = cut(d, 52)
                parent = root if a[1] == ROOT else paths[a[1]]; p = os.path.join(parent, name)
                if os.path.exists(p): answer = 0x2002
                elif size > FULL: answer = 0x200C
                else:
                    if kind == 0x3001: os.mkdir(p)
                    else: new = (p, size)
                    out = (STORE, a[1], handle(p))
            elif op == 0x100D:
                p, size = new
                try:
                    with open(p, 'wb') as f: data(f.write)
                    assert os.path.getsize(p) == size
                except ConnectionError: os.unlink(p); raise              # as Android does
            elif not os.path.exists(paths.get(a[0], '')): answer = 0x2009
            elif op == 0x1008:
                p = paths[a[0]]; st = os.stat(p); folder = os.path.isdir(p)
                back = struct.pack('<IHHIHIIIIIIIHII', STORE, 0x3001 if folder else 0x3000, 0, 0 if folder else min(st.st_size, ROOT), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) \
                    + string(os.path.basename(p)) + b'\0' + string(time.strftime('%Y%m%dT%H%M%S', time.localtime(st.st_mtime))) + b'\0'
            elif op == 0x1009: back = open(paths[a[0]], 'rb').read()
            elif op == 0x100B: p = paths.pop(a[0]); paths[a[0]] = ''; (os.rmdir if os.path.isdir(p) else os.unlink)(p)
            elif op == 0x9804: name, _ = cut(data(), 0); p = os.path.join(os.path.dirname(paths[a[0]]), name); os.rename(paths[a[0]], p); paths[a[0]] = p
            else: answer = 0x2005
            if back is not None:
                d = struct.pack('<IHHI', 12 + len(back), 2, op, n) + back
                for i in range(0, len(d), 16384): s.send(d[i:i + 16384])
            s.send(struct.pack('<IHHI%dI' % len(out), 12 + 4 * len(out), 3, answer, n, *out))
    except (ConnectionError, BrokenPipeError): pass
    s.close()
    if received > UNPLUG: break
