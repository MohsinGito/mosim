"""Generic MonoBehaviour reader driven by the decompiled C# (0 tokens).

The bundles carry no type trees, so script objects (xNode story/guide graphs, Timeline assets...) are read from raw bytes
with a layout built from REF/raw/code/**/*.cs (ILSpy output: one type per file, nested types indented by tabs, file-scoped
namespaces). Unity 2022.3 rules: base class fields first; public or [SerializeField] / [field: SerializeField] fields,
never static/const/readonly/[NonSerialized]; primitives < 4 bytes, strings and arrays are aligned to 4; UnityEngine.Object
fields are PPtrs (int32 file id + int64 path id); [Serializable] classes/structs inline (depth limit 10); arrays/lists of
those; no nested arrays, dictionaries, nullables, interfaces or abstract types (unless [SerializeReference]).
Verification: an object counts as read only when the reader ends exactly on its byte size. Nothing is guessed.

library use:  from mono_read import Schema, read_mono
              S = Schema(REF); value, ok, err = read_mono(S, obj, class_name, namespace)
"""
import os, re, struct, json

PRIM = {'bool': ('<?', 1), 'byte': ('<B', 1), 'sbyte': ('<b', 1), 'char': ('<H', 2), 'short': ('<h', 2),
        'ushort': ('<H', 2), 'int': ('<i', 4), 'uint': ('<I', 4), 'float': ('<f', 4), 'long': ('<q', 8),
        'ulong': ('<Q', 8), 'double': ('<d', 8)}
ALIASES = {'Boolean': 'bool', 'Byte': 'byte', 'SByte': 'sbyte', 'Int16': 'short', 'UInt16': 'ushort', 'Int32': 'int',
           'UInt32': 'uint', 'Int64': 'long', 'UInt64': 'ulong', 'Single': 'float', 'Double': 'double', 'String': 'string',
           'Char': 'char'}
# Unity built-in value types: list of (field, type)
BUILTIN = {
    'Vector2': [('x', 'float'), ('y', 'float')], 'Vector3': [('x', 'float'), ('y', 'float'), ('z', 'float')],
    'Vector4': [('x', 'float'), ('y', 'float'), ('z', 'float'), ('w', 'float')],
    'Quaternion': [('x', 'float'), ('y', 'float'), ('z', 'float'), ('w', 'float')],
    'Color': [('r', 'float'), ('g', 'float'), ('b', 'float'), ('a', 'float')],
    'Color32': [('rgba', 'uint')], 'Rect': [('x', 'float'), ('y', 'float'), ('width', 'float'), ('height', 'float')],
    'Vector2Int': [('x', 'int'), ('y', 'int')], 'Vector3Int': [('x', 'int'), ('y', 'int'), ('z', 'int')],
    'LayerMask': [('m_Bits', 'uint')], 'Bounds': [('m_Center', 'Vector3'), ('m_Extent', 'Vector3')],
    'RectOffset': [('m_Left', 'int'), ('m_Right', 'int'), ('m_Top', 'int'), ('m_Bottom', 'int')],
    'Matrix4x4': [('e%d' % i, 'float') for i in range(16)],
    'Keyframe': [('time', 'float'), ('value', 'float'), ('inSlope', 'float'), ('outSlope', 'float'),
                 ('weightedMode', 'int'), ('inWeight', 'float'), ('outWeight', 'float')],
    'AnimationCurve': [('m_Curve', 'List<Keyframe>'), ('m_PreInfinity', 'int'), ('m_PostInfinity', 'int'),
                       ('m_RotationOrder', 'int')],
    'Gradient': [('key%d' % i, 'Color') for i in range(8)] + [('ctime%d' % i, 'ushort!') for i in range(8)] +
                [('atime%d' % i, 'ushort!') for i in range(8)] + [('m_Mode', 'byte!'), ('m_ColorSpace', 'sbyte!'),
                                                                   ('m_NumColorKeys', 'byte!'), ('m_NumAlphaKeys', 'byte')],
    'ArgumentCache': [('m_ObjectArgument', 'PPtr'), ('m_ObjectArgumentAssemblyTypeName', 'string'),
                      ('m_IntArgument', 'int'), ('m_FloatArgument', 'float'), ('m_StringArgument', 'string'),
                      ('m_BoolArgument', 'bool')],
    'PersistentCall': [('m_Target', 'PPtr'), ('m_TargetAssemblyTypeName', 'string'), ('m_MethodName', 'string'),
                       ('m_Mode', 'int'), ('m_Arguments', 'ArgumentCache'), ('m_CallState', 'int')],
    'UnityEvent': [('m_PersistentCalls', 'List<PersistentCall>')],  # PersistentCallGroup.m_Calls, inlined
    'ExposedReference': [('exposedName', 'string'), ('defaultValue', 'PPtr')],
    # Wwise Unity integration (AK.Wwise.Event/Bank/RTPC/...): BaseType legacy id + guid, then the object reference
    'AKWwise': [('idInternal', 'int'), ('valueGuidInternal', 'bytes'), ('WwiseObjectReference', 'PPtr')],
    'PropertyName': [('id', 'string')],
}
# Types that are UnityEngine.Object (serialized as PPtr) when not defined in our sources
UNITY_OBJECTS = set('''ParticleSystemRenderer PlayableDirector SpriteMask SortingGroup Rigidbody Rigidbody2D Canvas CanvasGroup Object GameObject Component Transform RectTransform MonoBehaviour ScriptableObject Behaviour Sprite
Texture Texture2D Texture3D RenderTexture Cubemap Material Shader Mesh AnimationClip Animator RuntimeAnimatorController
AnimatorController AnimatorOverrideController Avatar AudioClip AudioSource TextAsset Font Camera Light ParticleSystem
Renderer MeshRenderer SkinnedMeshRenderer SpriteRenderer LineRenderer TrailRenderer Collider Collider2D BoxCollider
BoxCollider2D Rigidbody Rigidbody2D Canvas CanvasGroup Image RawImage Text Button Toggle Slider Graphic Selectable
ScrollRect InputField Dropdown Mask RectMask2D TextMeshPro TextMeshProUGUI TMP_Text TMP_FontAsset TMP_SpriteAsset
PlayableAsset TimelineAsset TrackAsset PlayableDirector SignalAsset SignalReceiver VideoClip VideoPlayer SpriteAtlas
PhysicMaterial PhysicsMaterial2D TerrainData NavMeshAgent SkeletonDataAsset AtlasAssetBase SpineAtlasAsset
SkeletonAnimation SkeletonGraphic SkeletonMecanim SkeletonRenderer CinemachineVirtualCamera CinemachineBrain
CinemachineVirtualCameraBase VolumeProfile Volume AnimationTrack AudioTrack ActivationTrack ControlTrack GroupTrack
SignalTrack MarkerTrack PlayableTrack LightingSettings Grid Tilemap TileBase Tile Sprite[] ComputeShader
PostProcessProfile UniversalRenderPipelineAsset ScriptableRendererData AvatarMask'''.split())
UI_OBJECTS = set('UIBehaviour Graphic MaskableGraphic Selectable Image RawImage Text Button ScrollRect'.split())
ENGINE_ENUMS = set('''SpriteMaskInteraction SpriteDrawMode SpriteTileMode SpriteSortPoint ShadowCastingMode LightProbeUsage
ReflectionProbeUsage MotionVectorGenerationMode AnimatorCullingMode AnimatorUpdateMode TextAnchor FilterMode TextureWrapMode
DirectorWrapMode DirectorUpdateMode PlayState CameraClearFlags RenderingPath'''.split())
NOT_SERIALIZED = set('''object Object? Type Action Func Delegate Dictionary HashSet Queue Stack IEnumerable IList
ICollection IDictionary Task UniTask CancellationToken CancellationTokenSource DateTime TimeSpan Guid Nullable
Coroutine Regex StringBuilder Lazy Tuple ValueTuple LinkedList SortedDictionary SortedList ConcurrentDictionary
IntPtr UIntPtr WaitForSeconds'''.split())

DECL = re.compile(r'^(\t*)((?:\[[^\]]*\]\s*)*)((?:(?:public|private|protected|internal|abstract|sealed|static|partial|new|'
                  r'readonly|unsafe|ref|file)\s+)*)(class|struct|enum|interface|record)\s+(\w+)\s*(<[^>]*>)?\s*'
                  r'(?::\s*([^{]+?))?\s*(?:where\s.*)?$')
FIELD = re.compile(r'^((?:(?:public|private|protected|internal|static|readonly|const|new|volatile|unsafe|fixed)\s+)*)'
                   r'([\w\.<>\[\],\s\?]+?)\s+(\w+)\s*(?:=.*)?;\s*$')
PROP = re.compile(r'^((?:(?:public|private|protected|internal|static|virtual|override|new|abstract)\s+)*)'
                  r'([\w\.<>\[\],\s\?]+?)\s+(\w+)\s*\{\s*(?:private\s+|protected\s+|internal\s+)?get;.*\}\s*(?:=.*;)?\s*$')


def split_generic(s):
    """'List<A<B>, C>' -> ('List', ['A<B>', 'C'])"""
    s = s.strip()
    i = s.find('<')
    if i < 0:
        return s, []
    head, inner = s[:i], s[i + 1:s.rfind('>')]
    args, d, cur = [], 0, ''
    for ch in inner:
        if ch == '<':
            d += 1
        elif ch == '>':
            d -= 1
        if ch == ',' and d == 0:
            args.append(cur.strip()); cur = ''
        else:
            cur += ch
    if cur.strip():
        args.append(cur.strip())
    return head.strip(), args


UNITY_VERSION = (2022, 3)  # the reference build (Unity 2022.3, URP)
FALSE_DEFINES = ('UNITY_EDITOR', 'UNITY_INCLUDE_TESTS', 'DEVELOPMENT_BUILD', 'CINEMACHINE_HDRP', 'CINEMACHINE_LWRP',
                 'CINEMACHINE_POST_PROCESSING_V2', 'CINEMACHINE_PHYSICS_2D_DISABLED', 'UNITY_WEBGL', 'UNITY_IOS',
                 'UNITY_STANDALONE', 'SPINE_TK2D', 'ENABLE_INPUT_SYSTEM', 'CINEMACHINE_UNITY_IMGUI')


def _define(name):
    m = re.match(r'UNITY_(\d{4})_(\d)_OR_NEWER$', name)
    if m:
        return (int(m.group(1)), int(m.group(2))) <= UNITY_VERSION
    m = re.match(r'UNITY_(\d{4})(?:_(\d))?$', name)
    if m:
        return int(m.group(1)) == UNITY_VERSION[0] and (m.group(2) is None or int(m.group(2)) == UNITY_VERSION[1])
    if any(name == f or name.startswith(f + '_') for f in FALSE_DEFINES):
        return False
    return True  # unknown project defines: keep the code (old behaviour)


def _define_expr(c):
    """#if condition -> bool for the player build (||, &&, !, parentheses)."""
    toks = re.findall(r'\|\||&&|!|\(|\)|\w+', c)
    py = ' '.join({'||': 'or', '&&': 'and', '!': 'not', '(': '(', ')': ')'}.get(t) or
                  ('True' if t == 'true' else 'False' if t == 'false' else repr(_define(t))) for t in toks)
    try:
        return bool(eval(py, {'__builtins__': {}}))
    except Exception:
        return True


class Schema:
    def __init__(self, ref, cache=True, extra_roots=()):
        """extra_roots: package sources (e.g. com.unity.timeline Runtime) for engine-side types the game DLLs lack."""
        self.ref = ref
        path = os.path.join(ref, 'index', 'cs_types.json')
        if cache and os.path.exists(path):
            self.types = json.load(open(path))
        else:
            self.types = self._scan(os.path.join(ref, 'raw', 'code'))
            json.dump(self.types, open(path, 'w'))
        for root in extra_roots:
            self.types.update(self._scan(root, package=True))
        self.qual = {}
        dll = os.path.join(ref, 'index', 'dll_types.json')
        if os.path.exists(dll):
            self._overlay(json.load(open(dll)))
        self.by_name = {}
        for full, t in self.types.items():
            self.by_name.setdefault(t['name'], []).append(full)
            self.qual.setdefault(full.replace('+', '.'), full)
        self._layout = {}

    def _overlay(self, meta):
        """DLL metadata (tools/dllmeta, exact field order and flags) replaces source-parsed types of the same name."""
        key = {}
        byfull = {}
        for v in meta.values():
            byfull.setdefault((v['asm'], v['full']), v)
        def kk(v):
            if v['full'] in key:
                return key[v['full']]
            r = (kk(byfull[(v['asm'], v['outer'])]) + '+' + v['name']) if v['outer'] and (v['asm'], v['outer']) in byfull \
                else v['full']
            key[v['full']] = r
            return r
        for v in meta.values():
            full = kk(v)
            gp = v['gp']
            def fix(t):
                t = re.sub(r'!(\d+)', lambda m: gp[int(m.group(1))] if int(m.group(1)) < len(gp) else 'object', t)
                return t
            fields = []
            for f in v['fields']:
                mods = [m for m in f['mods'] if m != 'nonserialized']
                attrs = list(f['attrs']) + (['NonSerialized'] if 'nonserialized' in f['mods'] else [])
                attrs = [a[:-9] if a.endswith('Attribute') else a for a in attrs]
                fields.append({'name': f['name'], 'type': fix(f['type']), 'mods': mods, 'attrs': attrs})
            bases = [fix(v['bas'])] if v['bas'] and v['bas'] not in ('System.Object', 'System.ValueType', 'System.Enum') else []
            mods = (['abstract'] if v['abs'] and v['kind'] == 'class' else [])
            self.types[full] = {'name': v['name'], 'ns': v['ns'], 'outer': key.get(v['outer']) if v['outer'] else None,
                                'kind': v['kind'], 'mods': mods, 'serializable': v['ser'], 'bases': bases,
                                'gparams': gp, 'fields': fields, 'enum_base': v['enumBase'], 'file': v['asm'] + '.dll'}

    # ---- C# scanning ----
    def _scan(self, root, package=False):
        types, files = {}, []
        for dp, dn, fn in os.walk(root):
            if package and os.sep + 'Editor' in dp[len(root):]:
                continue
            files += [os.path.relpath(os.path.join(dp, f), root) for f in fn if f.endswith('.cs')]
        for rel in sorted(files):  # compile order = sorted paths; decides field order of partial classes
            self._scan_file(os.path.join(root, rel), types, rel, package)
        return types

    @staticmethod
    def _normalize(text):
        """Package source -> ILSpy-like lines: player build only (#if UNITY_EDITOR dropped), tabs, attributes on
        their own line."""
        out, stack = [], []  # stack of (keep_this_branch, any_taken)
        for raw in text.split('\n'):
            st = raw.strip()
            m = re.match(r'#\s*(if|elif|else|endif)\b\s*(.*)', st)
            if m:
                kw, cond = m.group(1), m.group(2).split('//')[0].strip()
                def val(c):
                    return _define_expr(c)
                if kw == 'if':
                    v = val(cond); stack.append([v, v])
                elif kw == 'elif' and stack:
                    v = (not stack[-1][1]) and val(cond); stack[-1] = [v, stack[-1][1] or v]
                elif kw == 'else' and stack:
                    stack[-1] = [not stack[-1][1], True]
                elif kw == 'endif' and stack:
                    stack.pop()
                continue
            if any(not k for k, _ in stack) or st.startswith('#'):  # also #pragma/#region lines
                continue
            line = re.sub(r'\s*//.*$', '', raw) if '"' not in raw else raw
            line = line.rstrip().expandtabs(4)
            n = len(line) - len(line.lstrip(' '))
            line = '\t' * (n // 4) + line.lstrip(' ')
            ind = line[:len(line) - len(line.lstrip('\t'))]
            body = line.strip()
            while body.startswith('[') and ']' in body and not body.endswith(']'):
                d, i = 0, 0
                for i, ch in enumerate(body):
                    d += ch == '['; d -= ch == ']'
                    if d == 0:
                        break
                out.append(ind + body[:i + 1]); body = body[i + 1:].strip()
            md = re.match(r'^((?:(?:public|private|protected|internal|static|readonly|new)\s+)*)([\w\.<>\[\]]+)\s+'
                          r'(\w+(?:\s*,\s*\w+)+)\s*;$', body)
            if md:  # "public bool a, b;" -> one field per line
                for nm in md.group(3).split(','):
                    out.append(ind + md.group(1) + md.group(2) + ' ' + nm.strip() + ';')
                continue
            if (re.search(r'\b(class|struct)\s+\w+', body) and re.search(r'\{\s*\}$', body)) or \
                    re.search(r'\benum\s+\w+[^{]*\{[^{}]*\}\s*;?$', body):  # one-line empty type / enum
                out.append(ind + body[:body.index('{')].rstrip()); out.append(ind + '{'); out.append(ind + '}')
                continue
            if body.endswith('{') and body != '{' and body.count('{') == 1 and '}' not in body:  # K&R brace -> Allman
                out.append(ind + body[:-1].rstrip()); out.append(ind + '{')
                continue
            out.append(ind + body)
        joined = []  # field initializers continued on the next line ("Type m_X" / "= new Type(...);")
        for ln in out:
            b = ln.strip()
            if joined and b.startswith('=') and not b.startswith(('==', '=>')) and not joined[-1].rstrip().endswith((';', '{', '}')):
                joined[-1] = joined[-1].rstrip() + ' ' + b
            elif joined and joined[-1].count('(') > joined[-1].count(')') and ' = ' in joined[-1] and \
                    not joined[-1].rstrip().endswith((';', '{', '}')):
                joined[-1] = joined[-1].rstrip() + ' ' + b
            else:
                joined.append(ln)
        out = joined
        for i in range(len(out) - 1, -1, -1):  # attribute lines take the indent of the line they decorate
            b = out[i].strip()
            if b.startswith('[') and b.endswith(']'):
                j = i + 1
                while j < len(out) and not out[j].strip():
                    j += 1
                if j < len(out):
                    out[i] = out[j][:len(out[j]) - len(out[j].lstrip('\t'))] + b
        return out

    def _scan_file(self, path, types, rel, package=False):
        try:
            text = open(path, encoding='utf-8', errors='replace').read()
        except OSError:
            return
        lines = self._normalize(text) if package else text.split('\n')
        ns = ''
        stack = []  # (indent, fullname)
        attrs = []
        for raw in lines:
            line = raw.rstrip()
            if not line.strip():
                continue
            m = re.match(r'^namespace\s+([\w\.]+)\s*;?\s*$', line)
            if m:
                ns = m.group(1); continue
            ind = len(line) - len(line.lstrip('\t'))
            body = line.strip()
            while stack and stack[-1][0] >= ind and not (body in ('{', '}') and stack[-1][0] == ind):
                stack.pop()
            dm = DECL.match(line)
            if dm and '(' not in (dm.group(7) or ''):
                outer = stack[-1][1] if stack else None
                name = dm.group(5)
                full = (outer + '+' + name) if outer else ((ns + '.' + name) if ns else name)
                a = attrs + re.findall(r'\[([^\]]*)\]', dm.group(2) or '')
                bases = [b.strip() for b in (dm.group(7) or '').split(',') if b.strip()] if dm.group(7) else []
                # re-split bases with generics
                if dm.group(7):
                    bases, d, cur = [], 0, ''
                    for ch in dm.group(7):
                        d += ch == '<'; d -= ch == '>'
                        if ch == ',' and d == 0:
                            bases.append(cur.strip()); cur = ''
                        else:
                            cur += ch
                    if cur.strip():
                        bases.append(cur.strip())
                gp = [g.strip() for g in dm.group(6)[1:-1].split(',')] if dm.group(6) else []
                if 'partial' in dm.group(3).split() and full in types:  # partial: keep fields, add this part's
                    t0 = types[full]
                    t0['serializable'] = t0['serializable'] or any(
                        re.match(r'^(System\.)?Serializable(Attribute)?(\(\))?$', x.strip()) for x in a)
                    t0['bases'] = t0['bases'] or bases
                    stack.append((ind, full))
                    attrs = []
                    continue
                types[full] = {'name': name, 'ns': ns, 'outer': outer, 'kind': dm.group(4), 'mods': dm.group(3).split(),
                               'serializable': any(re.match(r'^(System\.)?Serializable(Attribute)?(\(\))?$', x.strip())
                                                   for x in a),
                               'bases': bases, 'gparams': gp, 'fields': [], 'enum_base': None, 'file': rel,
                               'package': package}
                if dm.group(4) == 'enum':
                    types[full]['enum_base'] = (dm.group(7) or 'int').strip()
                stack.append((ind, full))
                attrs = []
                continue
            if body.startswith('[') and body.endswith(']') and (not stack or ind <= stack[-1][0] + 1):
                attrs += re.findall(r'\[([^\]]*)\]', body)
                continue
            if not stack:
                attrs = []
                continue
            top_ind, top = stack[-1]
            if ind != top_ind + 1:
                if ind <= top_ind + 1 and not body.startswith('['):
                    attrs = []
                continue
            if body.startswith('[') and body.endswith(']'):
                attrs += re.findall(r'\[([^\]]*)\]', body)
                continue
            if body in ('{', '}'):
                continue
            t = types[top]
            if t['kind'] == 'enum':
                attrs = []
                continue
            fm = FIELD.match(body)
            if fm and '=>' not in body and '(' not in body.split('=')[0]:
                mods = fm.group(1).split()
                t['fields'].append({'name': fm.group(3), 'type': fm.group(2).strip(), 'mods': mods, 'attrs': attrs})
            else:
                pm = PROP.match(body)
                if pm and any(re.match(r'^field:\s*SerializeField', x) for x in attrs):
                    t['fields'].append({'name': '<%s>k__BackingField' % pm.group(3), 'type': pm.group(2).strip(),
                                        'mods': ['private'], 'attrs': ['SerializeField']})
            attrs = []

    # ---- resolution ----
    def resolve(self, name, ctx=None):
        """C# type name as written in ctx (full name of the declaring type) -> full name in self.types or None."""
        name = name.strip().replace('global::', '')
        name = re.sub(r'<.*>$', '', name) if '<' in name else name
        if name in self.qual:
            return self.qual[name]
        parts = name.split('.')
        cands = self.by_name.get(parts[-1], [])
        if not cands:
            return None
        if len(cands) == 1:
            return cands[0]
        # Outer.Inner or Namespace.Name written
        if len(parts) > 1:
            q = '.'.join(parts[:-1])
            for c in cands:
                t = self.types[c]
                if (t['outer'] and t['outer'].split('+')[-1].split('.')[-1] == parts[-2]) or t['ns'] == q:
                    return c
        # nested in ctx chain
        c2 = ctx
        while c2:
            for c in cands:
                if self.types[c]['outer'] == c2:
                    return c
            c2 = self.types.get(c2, {}).get('outer')
        # same namespace
        ns = self.types.get(ctx, {}).get('ns') if ctx else None
        for c in cands:
            if self.types[c]['ns'] == ns and not self.types[c]['outer']:
                return c
        for c in cands:
            if not self.types[c]['outer']:
                return c
        return cands[0]

    def base_of(self, full):
        t = self.types[full]
        for b in t['bases']:
            if t['kind'] != 'class':
                return None
            head, args = split_generic(b)
            r = self.resolve(head, full)
            if r and self.types[r]['kind'] == 'class':
                return (r, args)
            if not r and head.split('.')[-1] in UNITY_OBJECTS | {'MonoBehaviour', 'ScriptableObject', 'Component'}:
                return (head.split('.')[-1], [])
            if not r:
                hb = head.split('.')[-1]
                if not (hb.startswith('I') and hb[1:2].isupper()):
                    return (hb, [])
        return None

    def is_unity_object(self, full, seen=None):
        if full in UNITY_OBJECTS or full.split('.')[-1] in UI_OBJECTS:
            return True
        if full not in self.types:
            return False
        bs = self.types[full]['bases']
        if bs and split_generic(bs[0])[0].split('.')[-1] in UI_OBJECTS:  # UGUI bases are not in the game DLLs
            return True
        b = self.base_of(full)
        if not b:
            return False
        return self.is_unity_object(b[0])

    # ---- layout ----
    def fields_of(self, full, gargs=None, depth=0):
        """serialized fields [(name, type_spec)] of a class/struct incl. base classes."""
        t = self.types[full]
        sub = dict(zip(t['gparams'], gargs or []))
        out = []
        b = self.base_of(full)
        if b and b[0] in self.types:
            bt = self.types[b[0]]
            bargs = [sub.get(a, a) for a in b[1]]
            out += self.fields_of(b[0], bargs, depth)
        for f in t['fields']:
            mods, attrs = f['mods'], ' '.join(f['attrs'])
            if 'static' in mods or 'const' in mods or 'readonly' in mods:
                continue
            if re.search(r'\bNonSerialized\b', attrs):
                continue
            sref = bool(re.search(r'\bSerializeReference\b', attrs))
            pub = 'public' in mods
            if not (pub or re.search(r'\bSerializeField\b', attrs) or sref):
                continue
            typ = f['type']
            for k, v in sub.items():
                typ = re.sub(r'\b%s\b' % re.escape(k), v, typ)
            out.append((f['name'], ('SREF:' + typ) if sref else typ, full))
        return out


class Reader:
    def __init__(self, S, data, objects_hint=None):
        self.S, self.d, self.p = S, data, 0
        self.unknown = set()

    has_sref = False

    def registry(self):
        """ManagedReferencesRegistry (Unity 2021+): version 2, RefIds [{rid, type {class, ns, asm}, data}]."""
        ver = self.prim('int')
        out = {'version': ver, 'RefIds': []}
        if ver != 2:
            raise ValueError('registry version %d' % ver)
        n = self.prim('int')
        for _ in range(n):
            rid = self.prim('long')
            cls, ns, asm = self.string(), self.string(), self.string()
            full = None
            if cls:
                q = (ns + '.' + cls) if ns else cls
                full = self.S.qual.get(q) or self.S.resolve(cls)
                if not full:
                    raise ValueError('registry type %s not found' % q)
            data = self.obj(full) if full else None
            out['RefIds'].append({'rid': rid, 'type': cls, 'data': data})
        return out

    def align(self):
        self.p = (self.p + 3) & ~3

    def prim(self, t):
        fmt, n = PRIM[t]
        v = struct.unpack_from(fmt, self.d, self.p)[0]
        self.p += n
        return v

    def string(self):
        n = self.prim('int')
        if n < 0 or self.p + n > len(self.d):
            raise ValueError('bad string length %d at %d' % (n, self.p))
        s = self.d[self.p:self.p + n].decode('utf-8', 'replace')
        self.p += n
        self.align()
        return s

    def pptr(self):
        f = self.prim('int'); pid = self.prim('long')
        return {'f': f, 'p': pid} if (f or pid) else None

    def serializable_kind(self, typ, ctx, depth):
        """-> (kind, info) or None if Unity would not serialize this type."""
        typ = typ.strip()
        if typ.endswith('?'):
            return None
        if typ.endswith('[]'):
            inner = typ[:-2]
            if inner.endswith('[]') or inner.endswith(']'):
                return None
            k = self.serializable_kind(inner, ctx, depth)
            if not k or k[0] in ('array',):
                return None
            return ('array', (inner, k))
        head, args = split_generic(typ)
        hb = head.split('.')[-1]
        hb = ALIASES.get(hb, hb)
        if hb in ('List',) and args:
            k = self.serializable_kind(args[0], ctx, depth)
            if not k or k[0] == 'array':
                return None
            return ('array', (args[0], k))
        if hb in PRIM:
            return ('prim', hb)
        if hb == 'string':
            return ('string', None)
        if hb in NOT_SERIALIZED:
            return None
        if head.startswith('AK.Wwise.') and head.count('.') == 2:
            return ('builtin', 'AKWwise')
        cns = (self.S.types.get(ctx) or {}).get('ns') or ''
        if (head.startswith('UnityEngine.') and head.count('.') == 1) or (cns.startswith('UnityEngine') and '.' not in head):
            if hb in BUILTIN:
                return ('builtin', hb)
            if hb in UNITY_OBJECTS:
                return ('pptr', hb)
        if hb in ('UnityEvent', 'UnityEventBase'):
            return ('builtin', 'UnityEvent')
        full = self.S.resolve(head, ctx)
        if full and self._is_unity_event(full):
            return ('builtin', 'UnityEvent')
        ct = self.S.types.get(ctx) or {}
        if full and ct.get('package') and hb in BUILTIN and '.' not in head:
            fns = self.S.types[full].get('ns') or ''
            if not (fns == cns or cns.startswith(fns + '.')):  # package code means UnityEngine.Vector3, not a game type
                full = None
        if full is None:
            if hb in BUILTIN:
                return ('builtin', hb)
            if hb in UNITY_OBJECTS:
                return ('pptr', hb)
            if hb in ENGINE_ENUMS:
                return ('enum', (head, 'int'))
            if head.count('.') == 1 and head.split('.')[0] in UNITY_OBJECTS:  # engine nested enums (Camera.GateFitMode)
                return ('enum', (head, 'int'))
            self.unknown.add(head)
            return None
        t = self.S.types[full]
        if t['kind'] == 'enum':
            eb = ALIASES.get(t['enum_base'], t['enum_base'])
            if eb in ('long', 'ulong'):
                return None
            return ('enum', (full, eb))
        if t['kind'] == 'interface':
            return None
        if self.S.is_unity_object(full):
            return ('pptr', full)
        if hb in BUILTIN and full and not t['fields']:
            return ('builtin', hb)
        if t['kind'] in ('class', 'struct', 'record'):
            if 'abstract' in t['mods'] or 'static' in t['mods']:
                return None
            if not t['serializable']:
                return None
            if t['gparams'] and len(args) != len(t['gparams']):
                return None
            return ('class', (full, args))
        return None

    def _is_unity_event(self, full, depth=0):
        t = self.S.types.get(full)
        if not t or depth > 8:
            return False
        for b in t['bases']:
            bh = split_generic(b)[0].split('.')[-1]
            if bh in ('UnityEvent', 'UnityEventBase'):
                return True
            bf = self.S.resolve(split_generic(b)[0], full)
            if bf and self._is_unity_event(bf, depth + 1):
                return True
        return False

    def value(self, kind, info, ctx, depth, name=''):
        k = kind
        if k == 'prim':
            v = self.prim(info)
            if PRIM[info][1] < 4:
                self.align()
            return v
        if k == 'string':
            return self.string()
        if k == 'pptr':
            return self.pptr()
        if k == 'enum':
            full, eb = info
            v = self.prim(eb)
            if PRIM[eb][1] < 4:
                self.align()
            return v
        if k == 'builtin':
            out = {}
            for fn, ft in BUILTIN[info]:
                noalign = ft.endswith('!')
                ft = ft.rstrip('!')
                if ft in PRIM:
                    out[fn] = self.prim(ft)
                    if PRIM[ft][1] < 4 and not noalign:
                        self.align()
                elif ft == 'string':
                    out[fn] = self.string()
                elif ft == 'PPtr':
                    out[fn] = self.pptr()
                elif ft == 'bytes':
                    n = self.prim('int')
                    out[fn] = self.d[self.p:self.p + n].hex(); self.p += n
                    self.align()
                elif ft.startswith('List<'):
                    n = self.prim('int')
                    inner = ft[5:-1]
                    out[fn] = [self.value('builtin', inner, ctx, depth + 1) for _ in range(n)]
                    self.align()
                else:
                    out[fn] = self.value('builtin', ft, ctx, depth + 1)
            return out
        if k == 'array':
            inner, ik = info
            n = self.prim('int')
            if n < 0 or n > 1_000_000:
                raise ValueError('bad array length %d for %s at %d' % (n, name, self.p - 4))
            if ik[0] in ('prim', 'enum'):  # elements of primitive arrays are packed; only the array is aligned
                t = ik[1] if ik[0] == 'prim' else ik[1][1]
                out = [self.prim(t) for _ in range(n)]
            else:
                out = [self.value(ik[0], ik[1], ctx, depth + 1, name) for _ in range(n)]
            self.align()
            return out
        if k == 'class':
            full, args = info
            return self.obj(full, args, depth + 1)
        raise ValueError(k)

    def obj(self, full, gargs=None, depth=0):
        out = {}
        if depth > 10:
            return out
        for fname, ftyp, decl in self.S.fields_of(full, gargs):
            if ftyp.startswith('SREF:'):
                self.has_sref = True
                t = ftyp[5:].strip()
                if t.endswith('[]') or split_generic(t)[0].split('.')[-1] == 'List':
                    n = self.prim('int')
                    out[fname] = [{'rid': self.prim('long')} for _ in range(n)]
                    self.align()
                else:
                    out[fname] = {'rid': self.prim('long')}
                continue
            k = self.serializable_kind(ftyp, decl, depth)
            if not k:
                continue
            if k[0] == 'class' and depth + 1 > 10:
                continue
            out[fname] = self.value(k[0], k[1], decl, depth, fname)
        return out


def read_mono(S, raw, class_full):
    """raw = full MonoBehaviour bytes. Returns (dict, ok, err)."""
    r = Reader(S, raw)
    try:
        head = {'m_GameObject': r.pptr()}
        r.prim('byte'); r.align()
        head['m_Script'] = r.pptr()
        head['m_Name'] = r.string()
        body = r.obj(class_full)
        if r.p < len(raw) and r.has_sref:
            body['references'] = r.registry()
        if r.p != len(raw):
            # SerializeReference registry at the end (Unity 2021+): version int + RefIds
            return dict(head, **body), False, 'ended at %d of %d' % (r.p, len(raw))
        return dict(head, **body), True, None
    except Exception as e:
        return None, False, '%s: %s' % (type(e).__name__, e)
