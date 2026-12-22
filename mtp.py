# Android phones on Linux without GNOME, for android.js: speaks MTP straight to the phone's USB. GNOME lists the
# folders again for each song; this remembers what it has seen, so a song costs little more than its bytes.
# The same commands and answers as wpd.cs: a command per line on the input, tabs between fields, and every answer
# ends with OK or ERR. Ids are 'storage:handle'.   python3 mtp.py SERIAL [GNOME'S ADDRESS OF THE PHONE [look]]
# Only one program can hold the phone, so GNOME's is ended at 'open', and GNOME gets the phone back when this ends.
# look: only to see the storages of a phone GNOME doesn't show, so it isn't given back.
# What happened while connecting is left in ~/.cache/q2-sync-phone.log.
import calendar, ctypes, errno, fcntl, os, signal, socket, struct, subprocess, sys, threading, time

FOLDER, ROOT = 0x3001, 0xFFFFFFFF
FORMATS = {'mp3': 0x3009, 'wav': 0x3008, 'aif': 0x3007, 'aiff': 0x3007, 'wma': 0xB901, 'ogg': 0xB902, 'aac': 0xB903, 'm4a': 0xB982, 'flac': 0xB906}
CHUNK = 1 << 16
WAIT = 60000        # ms: phones may stop to write out what they have

class Failed(Exception):
    def __init__(self, code, text): super().__init__(text); self.code = code
def lost(text): return Failed('0x8007001F', text)
ANSWERS = {0x2009: ('0x80070490', 'Element not found.'), 0x200C: ('0x80070070', 'The phone is full.'), 0x200F: ('0x80070005', 'The phone doesn’t allow it.'),
           0x200E: ('0x80070005', 'The phone doesn’t allow it.'), 0x2013: ('0x80070005', 'The phone is locked.'), 0x2003: ('0x8007001F', 'The phone closed the connection.')}

# ---- the USB device, through the kernel's usbfs
class Bulk(ctypes.Structure): _fields_ = [('ep', ctypes.c_uint), ('len', ctypes.c_uint), ('timeout', ctypes.c_uint), ('data', ctypes.c_void_p)]
def code(way, n, size): return way << 30 | size << 16 | ord('U') << 8 | n
BULK, CLEAR_HALT, CLAIM, RELEASE = code(3, 2, ctypes.sizeof(Bulk)), code(2, 21, 4), code(2, 15, 4), code(2, 16, 4)
SYS = '/sys/bus/usb/devices'
def read(*parts):
    try:
        with open(os.path.join(SYS, *parts)) as f: return f.read().strip()
    except OSError: return ''

def find(serial):
    found = [d for d in os.listdir(SYS) if ':' not in d and read(d, 'serial') == serial]
    if not found: raise lost('The phone isn’t on the USB port.')
    return found[0], '/dev/bus/usb/%03d/%03d' % (int(read(found[0], 'busnum')), int(read(found[0], 'devnum')))

class Usb:
    def __init__(self, serial):
        d, node = find(serial)
        # Still image class, or a maker's own called MTP
        faces = sorted(i for i in os.listdir(os.path.join(SYS, d)) if i.startswith(d + ':')
                       and ((read(d, i, 'bInterfaceClass'), read(d, i, 'bInterfaceSubClass')) == ('06', '01') or read(d, i, 'interface') == 'MTP'))
        if not faces: raise Failed('0x802A0002', 'The phone isn’t in File transfer mode.')
        self.face = int(read(d, faces[0], 'bInterfaceNumber'), 16)
        self.out = self.into = self.events = None
        for e in os.listdir(os.path.join(SYS, d, faces[0])):
            if not e.startswith('ep_'): continue
            address, kind = int(read(d, faces[0], e, 'bEndpointAddress'), 16), read(d, faces[0], e, 'type')
            if kind == 'Interrupt': self.events = address
            elif kind == 'Bulk' and address & 0x80: self.into = address
            elif kind == 'Bulk': self.out = address; self.packet = int(read(d, faces[0], e, 'wMaxPacketSize'), 16) & 0x7ff
        if self.out is None or self.into is None: raise Failed('0x802A0002', 'The phone’s USB isn’t as expected.')
        self.fd = os.open(node, os.O_RDWR | os.O_CLOEXEC)
        try: fcntl.ioctl(self.fd, CLAIM, struct.pack('I', self.face))
        except OSError: os.close(self.fd); raise
        self.buffer = ctypes.create_string_buffer(CHUNK)
        self.ending = False
        if self.events is not None: threading.Thread(target=self.listen, daemon=True).start()
    def bulk(self, ep, buffer, n, timeout):
        b = Bulk(ep, n, timeout, ctypes.addressof(buffer))
        return fcntl.ioctl(self.fd, BULK, b)
    def write(self, data, timeout=WAIT):
        done = 0
        while True:
            part = data[done:done + CHUNK]
            ctypes.memmove(self.buffer, bytes(part), len(part))
            n = self.bulk(self.out, self.buffer, len(part), timeout)
            done += n
            if done >= len(data): return
            if n == 0: raise lost('The phone stopped taking data.')
    def read(self, timeout=WAIT):
        n = self.bulk(self.into, self.buffer, CHUNK, timeout)
        return self.buffer.raw[:n]
    def unstall(self):
        for ep in (self.out, self.into):
            try: fcntl.ioctl(self.fd, CLEAR_HALT, struct.pack('I', ep))
            except OSError: pass
    # What was left halfway for the program before
    def drain(self):
        try:
            for _ in range(2000): self.read(200)
        except OSError: pass
    # What the phone says on its own (new files…) isn't needed, but it may wait for someone to take it
    def listen(self):
        heard = ctypes.create_string_buffer(1024)
        while not self.ending:
            try: self.bulk(self.events, heard, 1024, 1000)
            except OSError as e:
                if e.errno != errno.ETIMEDOUT: return
    def close(self):
        self.ending = True
        try: fcntl.ioctl(self.fd, RELEASE, struct.pack('I', self.face))
        except OSError: pass
        os.close(self.fd)

# The tests' pretend phone: a socket in place of the cable
class Cable:
    packet = 1024
    def __init__(self, path):
        self.s = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        try: self.s.connect(path)
        except OSError: raise lost('The phone isn’t on the USB port.')
    def write(self, data, timeout=WAIT):
        self.s.settimeout(timeout / 1000)
        if not data: self.s.send(b'\0')         # a packet with nothing can't be sent here
        for i in range(0, len(data), CHUNK): self.s.send(data[i:i + CHUNK])
    def read(self, timeout=WAIT):
        self.s.settimeout(timeout / 1000)
        data = self.s.recv(CHUNK)
        if not data: raise OSError(errno.ENODEV, 'gone')
        return data
    def unstall(self): pass
    drain = unstall
    def close(self): self.s.close()

# ---- MTP
def text(s):
    units = (s + '\0').encode('utf-16-le')
    if len(units) > 510: raise Failed('0x8007007B', 'Its name is too long for the phone.')
    return bytes([len(units) // 2]) + units
def cut_text(data, at):
    n = data[at] * 2
    return data[at + 1:at + 1 + n].decode('utf-16-le', 'replace').rstrip('\0'), at + 1 + n
def words(data): return list(struct.unpack_from('<%dI' % struct.unpack_from('<I', data)[0], data, 4))
def when(s):        # 20261222T114700, the phone's own hour
    try:
        t = time.strptime(s[:15], '%Y%m%dT%H%M%S'); rest = s[15:].lstrip('.0123456789')
        if not rest: return time.mktime(t) * 1000
        zone = 0 if rest[0] == 'Z' else (1 if rest[0] == '+' else -1) * (int(rest[1:3]) * 60 + int(rest[-2:]))
        return (calendar.timegm(t) - zone * 60) * 1000
    except (ValueError, IndexError): return 0

class Mtp:
    def __init__(self, usb):
        self.usb, self.n = usb, 0
        try: self.ask(0x1002, 1, number=0, timeout=4000)
        except Failed as e:
            if getattr(e, 'answer', 0) != 0x201E: raise         # still open from before
            self.n = 0
            self.ask(0x1003, timeout=4000)
            self.ask(0x1002, 1, number=0, timeout=4000)
        self.n = 0
    # One operation. send: bytes, or (size, a function that gives the next bytes). Gives the phone's data and numbers.
    def ask(self, op, *numbers, send=None, number=None, timeout=WAIT, on_data=None):
        if number is None: self.n += 1; number = self.n
        early = None
        try:
            self.usb.write(struct.pack('<IHHI%dI' % len(numbers), 12 + 4 * len(numbers), 1, op, number, *numbers), timeout)
            if send is not None:
                try: self.push(op, number, send, timeout)
                except OSError as e:
                    if e.errno != errno.EPIPE: raise
                    self.usb.unstall()          # it said no before the end: its answer tells why
                    early = lost('The phone stopped taking the file.')
            data, answer, got = self.answer(number, timeout, on_data)
        except OSError as e:
            raise lost('The phone doesn’t answer.' if e.errno in (errno.ETIMEDOUT, None) else e.strerror or str(e))
        if answer != 0x2001:
            e = Failed(*ANSWERS.get(answer, ('0x80004005', 'The phone answered 0x%04X.' % answer))); e.answer = answer
            raise e
        if early: raise early
        return data, got
    def push(self, op, number, send, timeout):
        size, more = (len(send), None) if isinstance(send, (bytes, bytearray)) else send
        head = struct.pack('<IHHI', min(12 + size, 0xFFFFFFFF), 2, op, number)
        # First a packet with the header and the start, as libmtp does; then whole packets until the end
        first = min(size, 1012)
        self.usb.write(head + (more(first) if more else bytes(send[:first])), timeout)
        left, at = size - first, first
        while left:
            n = min(left, CHUNK)
            self.usb.write(more(n) if more else bytes(send[at:at + n]), timeout)
            left -= n; at += n
        if (12 + size) % self.usb.packet == 0: self.usb.write(b'', timeout)
    def answer(self, number, timeout, on_data):
        data = bytearray()
        while True:
            packet = self.usb.read(timeout)
            if len(packet) < 12: continue        # an empty one that ends the data
            size, kind, op, about = struct.unpack_from('<IHHI', packet)
            if kind == 2:
                got = len(packet)
                take = on_data or data.extend
                take(packet[12:])
                while got < size: packet = self.usb.read(timeout); got += len(packet); take(packet)
            elif kind == 3:
                if about != number and op != 0x201E: continue            # to something older
                return bytes(data), op, struct.unpack_from('<%dI' % ((size - 12) // 4), packet, 12)
            else: raise lost('The phone answered something else.')

def split(id): return [int(x) for x in id.split(':')]
class Phone:
    def __init__(self, usb): self.mtp = Mtp(usb)
    def stores(self):
        out = []
        for s in words(self.mtp.ask(0x1004)[0]):
            if not s & 0xFFFF: continue
            d = self.mtp.ask(0x1005, s)[0]
            size, free = struct.unpack_from('<QQ', d, 6)
            name, at = cut_text(d, 26)
            out.append(('F', '%d:%d' % (s, ROOT), 's', size, 0, free, name or cut_text(d, at)[0]))
        return out
    def list(self, id):
        if id == 'DEVICE': return self.stores()
        store, folder = split(id)
        out = []
        for h in words(self.mtp.ask(0x1007, store, 0, folder)[0]):
            try: d = self.mtp.ask(0x1008, h)[0]
            except Failed as e:
                if e.code == '0x8007001F': raise
                continue        # gone meanwhile
            kind, size = struct.unpack_from('<4xH2xI', d)
            name, at = cut_text(d, 52)
            _, at = cut_text(d, at)
            out.append(('F', '%d:%d' % (store, h), 'd' if kind == FOLDER else 'f', 0 if kind == FOLDER else size, round(when(cut_text(d, at)[0])), 0, name))
        return out
    def announce(self, parent, name, kind, size):
        store, folder = split(parent)
        now = text(time.strftime('%Y%m%dT%H%M%S'))
        info = struct.pack('<IHHIHIIIIIIIHII', store, kind, 0, min(size, 0xFFFFFFFF), 0, 0, 0, 0, 0, 0, 0, 0 if folder == ROOT else folder, 1 if kind == FOLDER else 0, 0, 0)
        got = self.mtp.ask(0x100C, store, folder, send=info + text(name) + b'\0' + now + b'\0')[1]
        return 'I', '%d:%d' % (got[0], got[2])
    def mkdir(self, parent, name): return [self.announce(parent, name, FOLDER, 0)]
    def put(self, parent, name, src):
        with open(src, 'rb', buffering=0) as f:
            size, told = os.fstat(f.fileno()).st_size, [0, 0.0]
            def more(n):
                data = f.read(n)
                while len(data) < n:
                    rest = f.read(n - len(data))
                    if not rest: data += bytes(n - len(data)); cut.append(1)     # the phone waits for what it was told
                    data += rest
                told[0] += n
                if time.monotonic() - told[1] > .1: say('P', told[0]); told[:] = [0, time.monotonic()]
                return data
            cut = []
            made = self.announce(parent, name, FORMATS.get(name.rsplit('.', 1)[-1].lower(), 0x3000), size)
            self.mtp.ask(0x100D, send=(size, more))
            if told[0]: say('P', told[0])
            if cut: self.delete(made[1]); raise Failed('0x80004005', 'The song changed while it was being copied.')
            return [made]
    def get(self, id, dst):
        with open(dst, 'wb') as f: self.mtp.ask(0x1009, split(id)[1], on_data=f.write)
    def rename(self, id, name): self.mtp.ask(0x9804, split(id)[1], 0xDC07, send=text(name))
    def delete(self, id): self.mtp.ask(0x100B, split(id)[1], 0)
    def close(self):
        try: self.mtp.ask(0x1003, timeout=4000)
        except Failed: pass

# ---- commands
# If Q2 Sync was closed, nobody listens; the song still gets to its end
def say(*fields):
    line = '\t'.join(str(f).replace('\t', ' ').replace('\n', ' ').replace('\r', ' ') for f in fields) + '\n'
    try: os.write(1, line.encode('utf-8', 'replace'))
    except BrokenPipeError: pass
def gio(*args):
    try: return subprocess.run(['gio', *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20).returncode == 0
    except (OSError, subprocess.TimeoutExpired): return False

def log(what):
    try:
        file = os.path.expanduser('~/.cache/q2-sync-phone.log')
        with open(file, 'w' if os.path.exists(file) and os.path.getsize(file) > 200000 else 'a') as f: f.write(time.strftime('%F %T ') + what + '\n')
    except OSError: pass

# Asked to let go of the phone (unmount), GNOME resets its USB. A real OnePlus then went down to USB 2
# or left File transfer mode, so nothing here resets it. When GNOME's program just ends, the phone doesn't notice.
def take(node):
    ended = 0
    for pid in filter(str.isdigit, os.listdir('/proc')):
        try:
            with open('/proc/%s/comm' % pid) as f:
                if f.read().strip() != 'gvfsd-mtp': continue
            if any(os.readlink(e.path) == node for e in os.scandir('/proc/%s/fd' % pid)): os.kill(int(pid), signal.SIGTERM); ended += 1
        except OSError: pass
    if ended: log('ended GNOME’s program'); time.sleep(.3)

def connect(serial, address, look):
    pretend, until, tries = os.environ.get('Q2SYNC_MTP'), time.monotonic() + (2 if look else 12), 0
    log('--- looking' if look else '--- connecting')
    while True:
        usb = None; tries += 1
        try:
            if address: take(find(serial)[1])
            usb = Cable(pretend) if pretend else Usb(serial)
            usb.drain()
            phone = Phone(usb)
            stores = phone.stores()
            log('connected, %d storages' % len(stores))
            if stores: return usb, phone
            raise lost('The phone shows no storage.')
        except (OSError, Failed) as e:
            log('try %d: %s' % (tries, e))
            if usb: usb.close()
            if isinstance(e, OSError) and e.errno in (errno.EACCES, errno.EPERM): raise lost('Linux doesn’t let Q2 Sync use the phone’s USB.')
            if time.monotonic() > until or pretend: raise lost(str(e))
            time.sleep(1)

# Asked to end, it finishes the song and gives the phone back: signals wait until it's between commands.
def held(on): signal.pthread_sigmask(signal.SIG_BLOCK if on else signal.SIG_UNBLOCK, [signal.SIGTERM])
def commands():
    while True:
        held(False); line = sys.stdin.buffer.readline(); held(True)
        if not line: return
        yield line

def main():
    held(True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    for s in (signal.SIGINT, signal.SIGHUP): signal.signal(s, signal.SIG_IGN)
    serial, address, look = sys.argv[1], (sys.argv[2:] or [''])[0], sys.argv[3:] == ['look']
    usb = phone = None
    try:
        for line in commands():
            name, *a = line.decode('utf-8').rstrip('\n').split('\t')
            if name == 'stop': continue         # a song always gets to its end: cut, it may leave the phone waiting
            try:
                if name == 'open': usb, phone = connect(serial, address, look)
                elif not phone: raise lost('Not connected.')
                elif name not in ('list', 'mkdir', 'put', 'get', 'rename', 'delete'): raise Failed('0x80004001', 'Not known.')
                else:
                    for f in getattr(phone, name)(*a) or []: say(*f)
                say('OK')
            except Failed as e: log('%s: %s' % (name, e)); say('ERR', e.code, e)
            except (OSError, ValueError, IndexError, KeyError, TypeError, struct.error) as e: log('%s: %r' % (name, e)); say('ERR', '0x80004005', getattr(e, 'strerror', None) or repr(e))
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        if phone: phone.close(); usb.close(); log('let go of the phone')
        if address and not look: log('GNOME has it back' if gio('mount', address) else 'GNOME couldn’t take it back')

if __name__ == '__main__': main()
