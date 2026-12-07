"""Decode every Luban binary table using the game's own (decompiled) reader code, without running the game's code.

Reads the C# readers (`X(ByteBuf _buf)` constructors, `DeserializeX` methods, `TbX` tables) from the decompiled
source and interprets that small C# subset in Python against the .bytes files. Enums come out as names.

usage: python3 -I luban_decode.py <code dir> <tables dir (*.g.bytes)> <out dir> [table-name ...]
writes <out>/<file>.json (rows) and <out>/_report.json (ok / failed per table)
"""
import json
import os
import re
import struct
import sys

sys.setrecursionlimit(10000)


# ---------- ByteBuf (Luban.dll) ----------
class Buf:
    def __init__(self, b):
        self.b, self.i = b, 0

    def uint(self):
        b, i = self.b, self.i
        n = b[i]
        if n < 0x80:
            self.i += 1
            return n
        if n < 0xC0:
            self.i += 2
            return ((n & 0x3F) << 8) | b[i + 1]
        if n < 0xE0:
            self.i += 3
            return ((n & 0x1F) << 16) | (b[i + 1] << 8) | b[i + 2]
        if n < 0xF0:
            self.i += 4
            return ((n & 0x0F) << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]
        self.i += 5
        return int.from_bytes(b[i + 1:i + 5], 'big')

    def ulong(self):
        b, i = self.b, self.i
        n = b[i]
        if n < 0xF0:
            return self.uint()
        be = lambda a, z: int.from_bytes(b[i + a:i + z], 'big')
        if n < 0xF8:
            self.i += 5
            return ((n & 7) << 32) | be(1, 5)
        if n < 0xFC:
            self.i += 6
            return ((((n & 3) << 8) | b[i + 1]) << 32) | be(2, 6)
        if n < 0xFE:
            self.i += 7
            return ((((n & 1) << 16) | be(1, 3)) << 32) | be(3, 7)
        if n < 0xFF:
            self.i += 8
            return (be(1, 4) << 32) | be(4, 8)
        self.i += 9
        return (be(1, 5) << 32) | be(5, 9)

    def read(self, kind):
        if kind in ('ReadInt', 'ReadSize'):
            v = self.uint()
            return v - (1 << 32) if v >= 1 << 31 else v
        if kind == 'ReadLong':
            v = self.ulong()
            return v - (1 << 64) if v >= 1 << 63 else v
        if kind == 'ReadBool':
            v = self.b[self.i] != 0
            self.i += 1
            return v
        if kind == 'ReadByte':
            v = self.b[self.i]
            self.i += 1
            return v
        if kind == 'ReadFloat':
            v = struct.unpack_from('<f', self.b, self.i)[0]
            self.i += 4
            return round(v, 6)
        if kind == 'ReadDouble':
            v = struct.unpack_from('<d', self.b, self.i)[0]
            self.i += 8
            return v
        if kind in ('ReadString', 'ReadNonNullString'):
            n = self.uint()
            v = self.b[self.i:self.i + n].decode('utf-8', 'replace')
            self.i += n
            return v if (n or kind == 'ReadNonNullString') else ('' if kind == 'ReadNonNullString' else None)
        raise ValueError('unknown read ' + kind)


# ---------- tokenizer ----------
TOK = re.compile(r'\s+|//[^\n]*|/\*.*?\*/|(?P<t>@?"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|0[xX][0-9a-fA-F]+[uUlL]*|\d+\.\d*[fFdDmM]?|\d+[uUlLfFdDmM]*|[A-Za-z_]\w*|=>|\+\+|--|&&|\|\||<<|==|!=|<=|>=|\+=|-=|\*=|/=|\?\?|[{}()\[\];,.<>=+\-*/%!?:&|^~])', re.S)


def tokens(src):
    out = []
    for m in TOK.finditer(src):
        if m.group('t'):
            out.append(m.group('t'))
    return out


class Ctl(Exception):
    pass


class Return(Ctl):
    def __init__(self, v):
        self.v = v


class Break(Ctl):
    pass


class Continue(Ctl):
    pass


# ---------- parser (statements + expressions) ----------
class P:
    def __init__(self, toks):
        self.t, self.i = toks, 0

    def peek(self, k=0):
        j = self.i + k
        return self.t[j] if j < len(self.t) else None

    def eat(self, x=None):
        v = self.peek()
        if x is not None and v != x:
            raise SyntaxError('expected %r got %r at %d: %s' % (x, v, self.i, ' '.join(self.t[max(0, self.i - 8):self.i + 8])))
        self.i += 1
        return v

    def ident(self, s):
        return s is not None and re.match(r'[A-Za-z_]\w*$', s) is not None

    # type: Name(.Name)* (<T,...>)? ([] )* ?
    def try_type(self):
        s = self.i
        try:
            if self.peek() == '(':
                self.eat()
                parts = [self.try_type_req()]
                while self.peek() == ',':
                    self.eat()
                    parts.append(self.try_type_req())
                self.eat(')')
                return '(%s)' % ','.join(parts)
            if not self.ident(self.peek()):
                raise SyntaxError
            name = self.eat()
            while self.peek() == '.' and self.ident(self.peek(1)):
                self.eat()
                name += '.' + self.eat()
            if self.peek() == '<':
                self.eat()
                args = [self.try_type_req()]
                while self.peek() == ',':
                    self.eat()
                    args.append(self.try_type_req())
                self.eat('>')
                name += '<%s>' % ','.join(args)
            if self.peek() == '?':
                self.eat()
            while self.peek() == '[' and self.peek(1) == ']':
                self.eat()
                self.eat()
                name += '[]'
            return name
        except SyntaxError:
            self.i = s
            return None

    def try_type_req(self):
        t = self.try_type()
        if t is None:
            raise SyntaxError
        return t

    def block(self):
        self.eat('{')
        out = []
        while self.peek() != '}':
            out.append(self.stmt())
        self.eat('}')
        return ('block', out)

    def stmt(self):
        p = self.peek()
        if p == '{':
            return self.block()
        if p == ';':
            self.eat()
            return ('block', [])
        if p == 'if':
            self.eat()
            self.eat('(')
            c = self.expr()
            self.eat(')')
            a = self.stmt()
            b = None
            if self.peek() == 'else':
                self.eat()
                b = self.stmt()
            return ('if', c, a, b)
        if p == 'for':
            self.eat()
            self.eat('(')
            init = None if self.peek() == ';' else self.simple()
            self.eat(';')
            cond = None if self.peek() == ';' else self.expr()
            self.eat(';')
            inc = []
            while self.peek() != ')':
                inc.append(self.expr())
                if self.peek() == ',':
                    self.eat()
            self.eat(')')
            return ('for', init, cond, inc, self.stmt())
        if p == 'while':
            self.eat()
            self.eat('(')
            c = self.expr()
            self.eat(')')
            return ('while', c, self.stmt())
        if p == 'foreach':
            self.eat()
            d = 0
            while True:
                x = self.eat()
                d += x == '('
                d -= x == ')'
                if d == 0:
                    break
            if self.peek() == '{':
                self.i = find_body(self.t, self.i)
            else:
                while self.eat() != ';':
                    pass
            return ('block', [])
        if p == 'return':
            self.eat()
            e = None if self.peek() == ';' else self.expr()
            self.eat(';')
            return ('return', e)
        if p == 'throw':
            while self.eat() != ';':
                pass
            return ('throw',)
        if p == 'break':
            self.eat()
            self.eat(';')
            return ('break',)
        if p == 'continue':
            self.eat()
            self.eat(';')
            return ('continue',)
        s = self.simple()
        self.eat(';')
        return s

    def simple(self):
        # local declaration?
        s = self.i
        if self.peek() in ('var',) or self.ident(self.peek()):
            t = self.try_type()
            if t is not None and self.ident(self.peek()) and self.peek(1) in ('=', ';', ','):
                decls = []
                while True:
                    name = self.eat()
                    e = None
                    if self.peek() == '=':
                        self.eat()
                        e = self.expr()
                    decls.append((name, e))
                    if self.peek() != ',':
                        break
                    self.eat()
                return ('decl', decls)
            self.i = s
        return ('expr', self.expr())

    # expressions, precedence climbing
    BIN = [('??',), ('||',), ('&&',), ('|',), ('^',), ('&',), ('==', '!='), ('<', '>', '<=', '>='), ('<<',), ('+', '-'), ('*', '/', '%')]

    def expr(self):
        lhs = self.ternary()
        if self.peek() in ('=', '+=', '-=', '*=', '/='):
            op = self.eat()
            return ('assign', op, lhs, self.expr())
        return lhs

    def ternary(self):
        c = self.binary(0)
        if self.peek() == '?':
            self.eat()
            a = self.expr()
            self.eat(':')
            b = self.expr()
            return ('cond', c, a, b)
        return c

    def binary(self, lvl):
        if lvl == len(self.BIN):
            return self.unary()
        lhs = self.binary(lvl + 1)
        while self.peek() in self.BIN[lvl]:
            op = self.eat()
            # '>' '>' as shift is tokenized separately in generics context; fine here
            rhs = self.binary(lvl + 1)
            lhs = ('bin', op, lhs, rhs)
        return lhs

    def unary(self):
        p = self.peek()
        if p in ('-', '!', '~', '+'):
            self.eat()
            return ('un', p, self.unary())
        if p in ('++', '--'):
            self.eat()
            return ('preinc', p, self.unary())
        if p == '(':
            s = self.i
            self.eat()
            t = self.try_type()
            if t is not None and self.peek() == ')':
                nxt = self.peek(1)
                if nxt is not None and (self.ident(nxt) or nxt == '(' or re.match(r'[\d"\']', nxt)) and nxt not in ('is', 'as'):
                    self.eat(')')
                    return ('cast', t, self.unary())
            self.i = s
        return self.postfix(self.primary())

    def args(self):
        self.eat('(')
        out = []
        while self.peek() != ')':
            if self.peek() in ('ref', 'out', 'in'):
                self.eat()
            out.append(self.expr())
            if self.peek() == ',':
                self.eat()
        self.eat(')')
        return out

    def primary(self):
        p = self.peek()
        if p == '(':
            self.eat()
            e = self.expr()
            self.eat(')')
            return e
        if p == 'new':
            self.eat()
            t = None
            if self.peek() != '[':
                s = self.i
                # parse type without array suffix
                name = self.eat()
                while self.peek() == '.':
                    self.eat()
                    name += '.' + self.eat()
                if self.peek() == '<':
                    self.i = s
                    t = self.try_type()
                    t = re.sub(r'(\[\])+$', '', t)
                else:
                    t = name
            if self.peek() == '[':
                self.eat()
                n = self.expr()
                self.eat(']')
                while self.peek() == '[' and self.peek(1) == ']':
                    self.eat()
                    self.eat()
                return ('newarr', t, n)
            a = self.args() if self.peek() == '(' else []
            init = []
            if self.peek() == '{':
                self.eat()
                while self.peek() != '}':
                    if self.ident(self.peek()) and self.peek(1) == '=':
                        name = self.eat()
                        self.eat('=')
                        init.append((name, self.expr()))
                    else:
                        init.append((None, self.expr()))
                    if self.peek() == ',':
                        self.eat()
                self.eat('}')
            return ('new', t, a, init)
        if p == 'default':
            self.eat()
            if self.peek() == '(':
                self.eat()
                self.try_type()
                self.eat(')')
            return ('lit', None)
        if p in ('true', 'false'):
            self.eat()
            return ('lit', p == 'true')
        if p == 'null':
            self.eat()
            return ('lit', None)
        if p is not None and re.match(r'\d', p):
            self.eat()
            s = p.rstrip('uUlLfFdDmM') if not p.lower().startswith('0x') else p.rstrip('uUlL')
            return ('lit', int(s, 16) if s.lower().startswith('0x') else (float(s) if '.' in s or p[-1] in 'fFdDmM' and not s.isdigit() else int(s)))
        if p is not None and p[:1] in ('"', '@'):
            self.eat()
            return ('lit', p.lstrip('@')[1:-1])
        if p is not None and p[:1] == "'":
            self.eat()
            return ('lit', p[1:-1])
        if self.ident(p):
            # generic static call like List<int>.X is rare; plain name
            return ('name', self.eat())
        raise SyntaxError('bad primary %r at %s' % (p, ' '.join(self.t[max(0, self.i - 8):self.i + 8])))

    def postfix(self, e):
        while True:
            p = self.peek()
            if p == '.':
                self.eat()
                e = ('member', e, self.eat())
            elif p == '(':
                e = ('call', e, self.args())
            elif p == '[':
                self.eat()
                idx = self.expr()
                self.eat(']')
                e = ('index', e, idx)
            elif p in ('++', '--'):
                self.eat()
                e = ('postinc', p, e)
            elif p == 'switch':
                self.eat()
                self.eat('{')
                arms = []
                while self.peek() != '}':
                    if self.peek() == '_':
                        self.eat()
                        key = None
                    else:
                        key = self.ternary()
                    self.eat('=>')
                    if self.peek() == 'throw':
                        while self.peek() not in (',', '}'):
                            self.eat()
                        val = ('throw',)
                    else:
                        val = self.expr()
                    arms.append((key, val))
                    if self.peek() == ',':
                        self.eat()
                self.eat('}')
                e = ('switch', e, arms)
            elif p == '!' and self.peek(1) in ('.', ')', ';', ','):
                self.eat()  # null-forgiving
            else:
                return e


# ---------- source index ----------
def find_body(toks, start):
    """toks[start] == '{' -> index after matching '}'"""
    d = 0
    for j in range(start, len(toks)):
        d += toks[j] == '{'
        d -= toks[j] == '}'
        if d == 0:
            return j + 1
    raise SyntaxError('unbalanced')


class Code:
    def __init__(self, root):
        self.ctor, self.deser, self.base, self.enums, self.ctor_base, self.bad = {}, {}, {}, {}, {}, {}
        for dp, _, fs in os.walk(root):
            for f in fs:
                if not f.endswith('.cs'):
                    continue
                src = open(os.path.join(dp, f), encoding='utf-8', errors='replace').read()
                if 'ByteBuf' not in src and 'enum ' not in src:
                    continue
                self.scan(src)

    def scan(self, src):
        for m in re.finditer(r'\benum\s+(\w+)(?:\s*:\s*\w+)?\s*\{([^}]*)\}', src):
            vals, cur = {}, -1
            for item in m.group(2).split(','):
                item = re.sub(r'\[[^\]]*\]', '', item).strip()
                if not item:
                    continue
                if '=' in item:
                    k, v = [x.strip() for x in item.split('=', 1)]
                    try:
                        cur = int(v, 0)
                    except ValueError:
                        cur = vals.get(v, cur + 1)
                else:
                    k, cur = item, cur + 1
                vals[k] = cur
            self.enums[m.group(1)] = {v: k for k, v in vals.items()}
        if 'ByteBuf' not in src:
            return
        toks = tokens(src)
        classes = set()
        i = 0
        while i < len(toks):
            t = toks[i]
            if t in ('class', 'struct') and i + 1 < len(toks):
                name = toks[i + 1]
                j = i + 2
                base = None
                if j < len(toks) and toks[j] == '<':
                    while toks[j] != '>':
                        j += 1
                    j += 1
                if j < len(toks) and toks[j] == ':':
                    base = toks[j + 1]
                self.base.setdefault(name, base)
                classes.add(name)
                if j < len(toks) and toks[j] == '(' and toks[j + 1] == 'ByteBuf':
                    k = j
                    while toks[k] != '{':
                        k += 1
                    end = find_body(toks, k)
                    body, q = [], k + 1
                    while q < end - 1:
                        if toks[q] == '=' and toks[q - 2] != 'const' and re.match(r'[A-Za-z_]\w*$', toks[q - 1]):
                            r = q + 1
                            while toks[r] != ';':
                                r += 1
                            seg = toks[r - 1:r]
                            try:
                                body.append(('expr', ('assign', '=', ('name', toks[q - 1]), P(toks[q + 1:r]).expr())))
                            except (SyntaxError, TypeError, IndexError):
                                pass
                            q = r
                        q += 1
                    self.ctor[(name, 1)] = ([toks[j + 2]], ('block', body), None)
            # constructor Name(ByteBuf _buf, ...) or static X DeserializeX(ByteBuf _buf, ...)
            is_ctor = t in classes and i + 3 < len(toks) and toks[i + 1] == '(' and toks[i + 2] == 'ByteBuf' and i > 0 and toks[i - 1] in ('public', 'private', 'protected', 'internal')
            is_des = t.startswith('Deserialize') and i + 3 < len(toks) and toks[i + 1] == '(' and toks[i + 2] == 'ByteBuf' and i > 1 and toks[i - 2] == 'static'
            if is_ctor or is_des:
                j, depth, params, last = i + 2, 0, [], None
                while True:
                    x = toks[j]
                    if x in ('<', '['):
                        depth += 1
                    elif x in ('>', ']'):
                        depth -= 1
                    elif x == ')' and depth == 0:
                        params.append(last)
                        break
                    elif x == ',' and depth == 0:
                        params.append(last)
                    last = x
                    j += 1
                j += 1
                basecall = None
                if toks[j] == ':':
                    k = j
                    while toks[k] != '{':
                        k += 1
                    if toks[j + 1] == 'base':
                        basecall = P(toks[j + 2:k]).args()
                    j = k
                if toks[j] != '{':
                    i += 1
                    continue
                end = find_body(toks, j)
                key = (t if is_ctor else t[len('Deserialize'):], len(params))
                try:
                    body = P(toks[j:end]).block()
                    (self.ctor if is_ctor else self.deser)[key] = (params, body, basecall)
                except (SyntaxError, TypeError, IndexError) as ex:
                    self.bad[key[0]] = str(ex)[:200]
                i = end
                continue
            i += 1


# ---------- interpreter ----------
class Obj(dict):
    pass


class Interp:
    def __init__(self, code):
        self.c = code

    def enum_name(self, t, v):
        t = t.split('.')[-1].rstrip('?')
        m = self.c.enums.get(t)
        if m is None or not isinstance(v, int):
            return v
        if v in m:
            return m[v]
        # flags
        names = [n for k, n in m.items() if k and v & k == k]
        return '|'.join(names) if names and sum(k for k, n in m.items() if n in names) == v else v

    def construct(self, cls, args):
        cls = cls.split('.')[-1]
        obj = Obj(__type=cls)
        self.run_ctor(cls, obj, args)
        return obj

    def run_ctor(self, cls, obj, args):
        r = self.c.ctor.get((cls, len(args)))
        if r is None:
            raise KeyError('no reader for %s/%d %s' % (cls, len(args), self.c.bad.get(cls, '')))
        params, body, basecall = r
        env = dict(zip(params, args))
        env['this'] = obj
        if basecall is not None:
            b = self.c.base.get(cls)
            bargs = [self.eval(x, env, obj) for x in basecall]
            if b and (b, len(bargs)) in self.c.ctor:
                self.run_ctor(b, obj, bargs)
        self.exec(body, env, obj)

    def deserialize(self, cls, args):
        cls = cls.split('.')[-1]
        r = self.c.deser.get((cls, len(args)))
        if r is not None:
            params, body, _ = r
            env = dict(zip(params, args))
            try:
                self.exec(body, env, None)
            except Return as ret:
                return ret.v
            return None
        return self.construct(cls, args)

    def exec(self, s, env, obj):
        k = s[0]
        if k == 'block':
            for x in s[1]:
                self.exec(x, env, obj)
        elif k == 'decl':
            for name, e in s[1]:
                env[name] = self.eval(e, env, obj) if e is not None else None
        elif k == 'expr':
            self.eval(s[1], env, obj)
        elif k == 'if':
            if self.eval(s[1], env, obj):
                self.exec(s[2], env, obj)
            elif s[3] is not None:
                self.exec(s[3], env, obj)
        elif k == 'for':
            if s[1] is not None:
                self.exec(s[1], env, obj)
            while s[2] is None or self.eval(s[2], env, obj):
                try:
                    self.exec(s[4], env, obj)
                except Break:
                    break
                except Continue:
                    pass
                for e in s[3]:
                    self.eval(e, env, obj)
        elif k == 'while':
            while self.eval(s[1], env, obj):
                try:
                    self.exec(s[2], env, obj)
                except Break:
                    break
                except Continue:
                    pass
        elif k == 'return':
            raise Return(self.eval(s[1], env, obj) if s[1] is not None else None)
        elif k == 'throw':
            raise RuntimeError('reader threw')
        elif k == 'break':
            raise Break()
        elif k == 'continue':
            raise Continue()

    def store(self, target, val, env, obj):
        k = target[0]
        if k == 'name':
            n = target[1]
            if n in env:
                env[n] = val
            elif obj is not None:
                obj[n] = val
            else:
                env[n] = val
        elif k == 'member':
            base = target[1]
            if base == ('name', 'this') or obj is None:
                (obj if obj is not None else env)[target[2]] = val
            else:
                o = self.eval(base, env, obj)
                if isinstance(o, dict):
                    o[target[2]] = val
        elif k == 'index':
            o = self.eval(target[1], env, obj)
            i = self.eval(target[2], env, obj)
            if isinstance(o, list):
                while len(o) <= i:
                    o.append(None)
                o[i] = val
            elif isinstance(o, dict):
                o[i] = val
        else:
            raise SyntaxError('bad store')

    def eval(self, e, env, obj):
        k = e[0]
        if k == 'lit':
            return e[1]
        if k == 'name':
            n = e[1]
            if n in env:
                return env[n]
            if obj is not None and n in obj:
                return obj[n]
            return ('static', n)
        if k == 'assign':
            op, tgt = e[1], e[2]
            v = self.eval(e[3], env, obj)
            if op != '=':
                cur = self.eval(tgt, env, obj)
                v = {'+=': lambda a, b: a + b, '-=': lambda a, b: a - b, '*=': lambda a, b: a * b, '/=': lambda a, b: a // b}[op](cur, v)
            self.store(tgt, v, env, obj)
            return v
        if k == 'cast':
            v = self.eval(e[2], env, obj)
            t = e[1]
            if t in ('int', 'long', 'short', 'byte', 'uint', 'ulong', 'float', 'double', 'bool', 'object', 'string'):
                return v
            return self.enum_name(t, v)
        if k == 'bin':
            op = e[1]
            if op == '&&':
                return bool(self.eval(e[2], env, obj)) and bool(self.eval(e[3], env, obj))
            if op == '||':
                return bool(self.eval(e[2], env, obj)) or bool(self.eval(e[3], env, obj))
            a, b = self.eval(e[2], env, obj), self.eval(e[3], env, obj)
            if op == '??':
                return a if a is not None else b
            f = {'+': lambda: a + b, '-': lambda: a - b, '*': lambda: a * b, '/': lambda: int(a / b) if isinstance(a, int) and isinstance(b, int) else a / b, '%': lambda: a % b,
                 '<': lambda: a < b, '>': lambda: a > b, '<=': lambda: a <= b, '>=': lambda: a >= b, '==': lambda: a == b, '!=': lambda: a != b,
                 '&': lambda: a & b, '|': lambda: a | b, '^': lambda: a ^ b, '<<': lambda: a << b, '>>': lambda: a >> b, '>>>': lambda: a >> b}[op]
            return f()
        if k == 'un':
            v = self.eval(e[2], env, obj)
            return {'-': lambda: -v, '!': lambda: not v, '~': lambda: ~v, '+': lambda: v}[e[1]]()
        if k in ('preinc', 'postinc'):
            cur = self.eval(e[2], env, obj)
            nv = cur + (1 if e[1] == '++' else -1)
            self.store(e[2], nv, env, obj)
            return nv if k == 'preinc' else cur
        if k == 'cond':
            return self.eval(e[2] if self.eval(e[1], env, obj) else e[3], env, obj)
        if k == 'newarr':
            n = self.eval(e[2], env, obj)
            return [None] * n
        if k == 'new':
            t = e[1] or ''
            base = t.split('<')[0].split('.')[-1]
            if base in ('List', 'HashSet', 'Queue', 'Stack', 'LinkedList'):
                return [self.eval(x, env, obj) for _, x in (e[3] if len(e) > 3 else [])]
            if base in ('Dictionary', 'SortedDictionary', 'ConcurrentDictionary'):
                return {}
            init = e[3] if len(e) > 3 else []
            if base in ('List', 'HashSet', 'Queue', 'Stack', 'LinkedList') or base in ('Dictionary', 'SortedDictionary', 'ConcurrentDictionary'):
                pass
            args = [self.eval(a, env, obj) for a in e[2]]
            if args and isinstance(args[0], Buf):
                return self.construct(base, args)
            if init:
                o = Obj(__type=base)
                for name, x in init:
                    v = self.eval(x, env, obj)
                    if name is not None:
                        o[name] = v
                return o
            if base == 'SerializationException' or base.endswith('Exception'):
                return None
            # other value types (e.g. Vector3(x,y,z)): keep the args
            return Obj(__type=base, args=args) if args else Obj(__type=base)
        if k == 'switch':
            v = self.eval(e[1], env, obj)
            for key, val in e[2]:
                if key is None or self.eval(key, env, obj) == v:
                    if val == ('throw',):
                        raise RuntimeError('unknown type id %r' % (v,))
                    return self.eval(val, env, obj)
            raise RuntimeError('switch: no arm for %r' % (v,))
        if k == 'index':
            o = self.eval(e[1], env, obj)
            i = self.eval(e[2], env, obj)
            if isinstance(o, list):
                return o[i] if 0 <= i < len(o) else None
            if isinstance(o, dict):
                return o.get(i)
            return None
        if k == 'member':
            base = e[1]
            if base == ('name', 'this'):
                return obj.get(e[2]) if obj is not None else None
            o = self.eval(base, env, obj)
            if isinstance(o, tuple) and o[0] == 'static':
                # enum constant: Type.Member
                m = self.c.enums.get(o[1].split('.')[-1])
                if m is not None:
                    rev = {v: k2 for k2, v in m.items()}
                    if e[2] in rev:
                        return e[2]
                return ('static', o[1] + '.' + e[2])
            if isinstance(o, list) and e[2] in ('Count', 'Length'):
                return len(o)
            if isinstance(o, dict) and e[2] == 'Count':
                return len(o)
            if isinstance(o, dict):
                return o.get(e[2])
            return None
        if k == 'call':
            fn = e[1]
            args = [self.eval(a, env, obj) for a in e[2]]
            if fn[0] == 'member':
                recv, meth = fn[1], fn[2]
                if recv == ('name', '_buf') and meth.startswith('Read'):
                    return env['_buf'].read(meth)
                if meth.startswith('Deserialize') and args and isinstance(args[0], Buf):
                    return self.deserialize(meth[len('Deserialize'):], args)
                o = self.eval(recv, env, obj)
                if isinstance(o, list) and meth in ('Add', 'Enqueue', 'Push', 'AddLast'):
                    o.append(args[0])
                    return None
                if isinstance(o, dict) and meth in ('Add', 'TryAdd') and len(args) == 2:
                    k2 = args[0]
                    o[k2 if isinstance(k2, (int, str, float, bool)) or k2 is None else json.dumps(k2, default=str)] = args[1]
                    return True
                if isinstance(o, dict) and meth == 'TryAdd' and len(args) == 1:
                    return None
                if isinstance(o, list) and meth == 'ToArray':
                    return list(o)
                return None  # PostInit, ResolveRef, helpers: ignore
            if fn[0] == 'name' and fn[1].startswith('Deserialize') and args and isinstance(args[0], Buf):
                return self.deserialize(fn[1][len('Deserialize'):], args)
            return None
        raise SyntaxError('eval ' + k)


# ---------- tables ----------
def tables_list(code_root):
    src = open(os.path.join(code_root, 'Common', 'Tables.cs'), encoding='utf-8').read()
    return re.findall(r'new (\w+)\(loader\("([^"]+)"\)\)', src)


def clean(v):
    if isinstance(v, Obj):
        return {k: clean(x) for k, x in v.items() if k != '__type' or len(v) == 1 or True}
    if isinstance(v, dict):
        return {str(k): clean(x) for k, x in v.items()}
    if isinstance(v, list):
        return [clean(x) for x in v]
    if isinstance(v, tuple):
        return None
    return v


def main():
    code_root, tables_dir, out = sys.argv[1:4]
    only = set(sys.argv[4:])
    os.makedirs(out, exist_ok=True)
    code = Code(code_root)
    it = Interp(code)
    files = {}
    for f in sorted(os.listdir(tables_dir)):  # small tables that happen to be valid UTF-8 were saved as .g.txt
        for ext in ('.g.txt', '.g.bytes'):
            if f.endswith(ext):
                files[f[:-len(ext)]] = os.path.join(tables_dir, f)
    report = {}
    for tb, name in tables_list(code_root):
        base = name.split('/')[-1]
        if only and base not in only and name not in only:
            continue
        f = files.get(base)
        if not f:
            report[name] = {'ok': False, 'why': 'no file'}
            continue
        buf = Buf(open(f, 'rb').read())
        try:
            o = it.construct(tb, [buf])
            rows = o.get('_dataList')
            if rows is None:
                rows = [o['_data']] if o.get('_data') is not None else [v for k, v in o.items() if k != '__type']
            rows = clean(rows)
            for r in rows:
                if isinstance(r, dict) and r.get('__type') == r.get('__type'):
                    pass
            left = len(buf.b) - buf.i
            with open(os.path.join(out, base + '.json'), 'w', encoding='utf-8') as fh:
                json.dump(rows, fh, ensure_ascii=False)
            report[name] = {'ok': left == 0, 'rows': len(rows) if isinstance(rows, list) else 1, 'left': left, 'class': tb}
        except Exception as ex:
            report[name] = {'ok': False, 'why': '%s: %s' % (type(ex).__name__, str(ex)[:200]), 'at': buf.i, 'size': len(buf.b), 'class': tb}
    with open(os.path.join(out, '_report.json'), 'w') as fh:
        json.dump(report, fh, indent=1)
    ok = sum(1 for r in report.values() if r.get('ok'))
    print('%d/%d tables decoded fully' % (ok, len(report)))
    for n, r in report.items():
        if not r.get('ok'):
            print('  FAIL', n, r.get('why') or 'left %s bytes' % r.get('left'))


if __name__ == '__main__':
    main()
