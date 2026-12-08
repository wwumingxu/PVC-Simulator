"""Project-owned map drafts, exports and preferences. HTTP clients never supply a path."""
import base64
import binascii
import hashlib
import json
import math
import os
from pathlib import Path
import re
import struct
import sys
import tempfile
import threading
import uuid

from editor_course import checked_course
from editor_fixtures import placement

_lock = threading.RLock()
_bend = {'radius':(.5,8), 'angle':(5,270)}
_ring = {'length':(.5,20), 'radius':(.5,8)}
_limits = {'straight':{'length':(.25,20)}, 'curve-left':_bend, 'curve-right':_bend,
           'ring-left':_ring, 'ring-right':_ring, 'figure8':_ring, 'cross':{'length':(1,20)},
           'cross-ring':{'length':(0,20), 'radius':(.5,8)}}
_branch = re.compile(r'[a-f0-9-]{32,36}')
_reserved = re.compile(r'^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)', re.I)
_png_max_bytes = 16 * 1024 * 1024


def _json_bytes(obj):
    return (json.dumps(obj, ensure_ascii=False, allow_nan=False, indent=2) + '\n').encode('utf-8')


def _atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.gatecar-', delete=False) as f:
            tmp = Path(f.name)
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def _read(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def _digest(content):
    return hashlib.sha256(content).hexdigest() if content is not None else None


def _draft(doc):
    if not isinstance(doc, dict) or doc.get('format') != 'gatecar-piece-project' or type(doc.get('version')) is not int or doc['version'] != 1:
        raise ValueError('需要可编辑的赛道拼装工程')
    name, pieces = doc.get('name'), doc.get('pieces')
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80 or not isinstance(pieces, list) or len(pieces) > 200:
        raise ValueError('赛道名称或元件数量无效')
    ids = set()
    for p in pieces:
        if not isinstance(p, dict) or not isinstance(p.get('type'),str) or p['type'] not in _limits:
            raise ValueError('元件类型或编号无效')
        pid=p.get('id')
        if not ((isinstance(pid,str) and pid.strip() and len(pid)<=80) or
                (type(pid) is int and abs(pid)<=2**53-1)) or str(pid) in ids:
            raise ValueError('元件编号无效或重复')
        ids.add(str(pid))
        # Absent dimensions use the editor's defaults; supplied ones must also reopen there.
        for key,(lo,hi) in {**_limits[p['type']], 'x':(-1000,1000), 'y':(-1000,1000),
                            'heading':(-sys.float_info.max,sys.float_info.max)}.items():
            if key in p and (type(p[key]) not in (int,float) or not lo<=p[key]<=hi):
                raise ValueError('元件坐标、朝向或尺寸无效')
        features = p.get('features', [])
        if not isinstance(features, list):
            raise ValueError('元件设施应为列表')
        feature_ids = set()
        if p['type']=='cross-ring' and p.get('side','left') not in ('left','right'):
            raise ValueError('十字圆环绕行方向无效')
        part_count = {'cross':2, 'ring-left':3, 'ring-right':3, 'cross-ring':3, 'figure8':4}.get(p['type'], 1)
        for feature in features:
            placement(feature, 'part', part_count)
            fid = feature.get('id')
            if not isinstance(fid, str) or not fid.strip() or len(fid) > 80 or fid in feature_ids:
                raise ValueError('设施编号无效或重复')
            feature_ids.add(fid)
    choice = doc.get('launch')
    if choice is not None and choice != {'mode':'road'}:
        if not isinstance(choice, dict) or set(choice) != {'mode','pieceId','featureId'} or choice['mode'] != 'zebra':
            raise ValueError('发车方式无效')
        host = next((p for p in pieces if str(p['id']) == choice['pieceId']), None)
        if not host or not any(f['kind'] == 'zebra' and f['id'] == choice['featureId'] for f in host.get('features', [])):
            raise ValueError('选定的发车斑马线不存在')
    return doc


def documents(root, scope, packet):
    # scope comes from Handler's checked local Host, not from request JSON.
    folder = root / 'drafts'
    main = folder / (scope + '.gatecar.json')
    op, branch = packet.get('op'), packet.get('branch') or ''
    if not isinstance(branch, str) or (branch and not _branch.fullmatch(branch)):
        raise ValueError('草稿标识无效')
    dest = folder / 'copies' / f'{scope}-{branch}.gatecar.json' if branch else main
    with _lock:
        before = _read(dest)
        if op == 'open':
            legacy = packet.get('legacy')
            archived = None
            if legacy is not None:
                incoming = _json_bytes(_draft(legacy))
                if before is None:
                    _atomic(dest, incoming)
                    before = incoming
                elif json.loads(before) != legacy:
                    stem=f'{scope}-{_digest(incoming)[:16]}'
                    for number in range(1,10001):
                        archived = folder / 'imported' / (stem+(f' ({number})' if number>1 else '')+'.gatecar.json')
                        existing=_read(archived)
                        if existing==incoming:break
                        if existing is None:
                            _atomic(archived,incoming)
                            break
                    else:raise ValueError('迁移草稿副本过多')
            return dict(draft=json.loads(before) if before else None, revision=_digest(before), path=str(dest),
                        legacySaved=legacy is not None, importedPath=str(archived) if archived else None)
        if op != 'save':
            raise ValueError('未知草稿操作')
        incoming = _json_bytes(_draft(packet.get('draft')))
        if before == incoming:
            return dict(revision=_digest(before), path=str(dest), branch=branch)
        if _digest(before) != packet.get('revision'):
            # Another tab updated the main draft. Keep both designs; never silently overwrite it.
            token = packet.get('tab')
            if not isinstance(token, str) or not _branch.fullmatch(token):
                raise ValueError('另一个窗口已更新草稿，请先保存工程副本')
            branch = token
            dest = folder / 'copies' / f'{scope}-{branch}.gatecar.json'
            previous=_read(dest)
            if previous is not None and previous!=incoming:
                branch=uuid.uuid4().hex
                dest=folder/'copies'/f'{scope}-{branch}.gatecar.json'
        _atomic(dest, incoming)
        return dict(revision=_digest(incoming), path=str(dest), branch=branch)


def brick(root, scope, packet):
    target = root / 'settings' / (scope + '-brick.json')
    pick = packet.get('pick')
    if pick is not None and not (isinstance(pick, list) and len(pick) == 2 and
                                 all(type(n) in (float, int) and math.isfinite(n) and abs(n) <= 1050 for n in pick)):
        raise ValueError('砖位无效')
    with _lock:
        if packet.get('op') == 'save':
            _atomic(target, _json_bytes({'pick': pick}))
        elif packet.get('op') == 'open':
            if pick is not None and not target.exists():
                _atomic(target, _json_bytes({'pick': pick}))
        else:
            raise ValueError('未知砖位操作')
        raw = _read(target)
        return json.loads(raw) if raw else {'pick': None}


def _export_name(name, suffix):
    if not isinstance(name, str) or len(name) > 240:
        raise ValueError('导出文件名无效')
    clean = re.sub(r'[\x00-\x1f<>:"/\\|?*]', '_', name).strip(' .')
    if clean.lower().endswith(suffix):
        clean = clean[:-len(suffix)]
    clean = clean[:95].strip(' .') or 'GateCar'
    if _reserved.match(clean):
        clean = '_' + clean
    return clean, suffix


def export_file(root, name, suffix, content):
    stem, suffix = _export_name(name, suffix)
    folder = root / 'exports'
    folder.mkdir(parents=True, exist_ok=True)
    # Exclusive reservation also protects against another simulator process choosing the same name.
    for i in range(1, 10001):
        dest = folder / (stem + (f' ({i})' if i > 1 else '') + suffix)
        try:
            dest.touch(exist_ok=False)
        except FileExistsError:
            continue
        try:
            _atomic(dest, content)
        except Exception:
            dest.unlink(missing_ok=True)
            raise
        return {'filename': dest.name, 'path': str(dest)}
    raise ValueError('同名导出文件过多，请换一个文件名')


def _track_png(encoded):
    if not isinstance(encoded, str) or len(encoded) > 4 * ((_png_max_bytes + 2) // 3):
        raise ValueError('需要 16 MiB 以内的赛道 PNG 图片')
    try:
        data = base64.b64decode(encoded, validate=True)
    except ValueError as exc:
        raise ValueError('赛道 PNG 编码无效') from exc
    if (len(data) > _png_max_bytes or len(data) < 45
            or not data.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR')):
        raise ValueError('赛道 PNG 格式无效')
    width, height = struct.unpack_from('>II', data, 16)
    if not (1 <= width <= 8192 and 1 <= height <= 8192):
        raise ValueError('赛道 PNG 宽高应在 1 至 8192 像素之间')
    view = memoryview(data)
    offset, has_pixels = 8, False
    while offset + 12 <= len(data):
        size, kind = struct.unpack_from('>I4s', data, offset)
        end = offset + 8 + size
        if end + 4 > len(data) or binascii.crc32(view[offset + 4:end]) != struct.unpack_from('>I', data, end)[0]:
            break
        offset = end + 4
        if kind == b'IDAT' and size:
            has_pixels = True
        if kind == b'IEND':
            if has_pixels and size == 0 and offset == len(data):
                return data
            break
    raise ValueError('赛道 PNG 数据损坏或不完整')


def structured_export(root, packet):
    kind, content = packet.get('kind'), packet.get('data')
    if kind == 'track-png':
        return export_file(root, packet.get('name'), '.png', _track_png(content))
    if kind == 'draft':
        _draft(content)
        suffix = '.gatecar.json'
    elif kind == 'track':
        checked_course(content)
        suffix = '.track.json'
    elif kind == 'journal' and isinstance(content, dict) and isinstance(content.get('runs'), list):
        suffix = '.json'
    else:
        raise ValueError('不支持这种项目导出')
    return export_file(root, packet.get('name'), suffix, _json_bytes(content))
