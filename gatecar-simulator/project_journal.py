"""Shared, transactional run notebook in the simulator's project data directory."""
from contextlib import closing
import json
import math
import re
import sqlite3


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':'), sort_keys=True)


def _header(raw):
    if (not isinstance(raw, dict) or not isinstance(raw.get('id'), str)
            or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', raw['id'])
            or not isinstance(raw.get('config'), dict) or not isinstance(raw.get('metrics'), dict)
            or not isinstance(raw.get('startedAt'), str) or not isinstance(raw.get('status'), str)
            or 'trajectory' in raw):
        raise ValueError('发车记录格式不正确')
    n = raw['metrics'].get('samples')
    if type(n) is not int or not 0 <= n <= 2_000_000:
        raise ValueError('发车轨迹点数无效')
    encoded = _json(raw)
    if len(encoded.encode('utf-8')) > 512_000:
        raise ValueError('发车记录的参数或事件过大')
    return raw['id'], n, encoded


def _points(points):
    if not isinstance(points, list) or len(points) > 2_000_000:
        raise ValueError('发车轨迹块无效')
    previous = -1.
    for p in points:
        if (not isinstance(p, list) or len(p) != 3 or
                not all(type(v) in (int, float) and math.isfinite(v) for v in p) or
                p[0] < 0 or p[0] <= previous):
            raise ValueError('轨迹必须由按时间排列的 [秒, x, y] 组成')
        previous = p[0]
    return _json(points)


def _open(root):
    directory = root / 'journal'
    directory.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(directory / 'runs.sqlite3', timeout=12, isolation_level=None)
    try:
        db.execute('PRAGMA temp_store=MEMORY')
        db.execute('PRAGMA foreign_keys=ON')
        db.executescript('''
            CREATE TABLE IF NOT EXISTS runs (
                id TEXT PRIMARY KEY, started TEXT NOT NULL, samples INTEGER NOT NULL,
                header TEXT NOT NULL, legacy_source TEXT
            );
            CREATE TABLE IF NOT EXISTS paths (
                id TEXT NOT NULL REFERENCES runs(id), start INTEGER NOT NULL,
                points TEXT NOT NULL, last_t REAL NOT NULL, PRIMARY KEY(id,start)
            );
        ''')
    except BaseException:
        db.close()
        raise
    return db


def _save(db, p, importing, scope):
    header = p.get('header')
    key, n, body = _header(header)
    points = p.get('points')
    data = _points(points)
    start = 0 if importing else p.get('start')
    if type(start) is not int or start < 0 or start + len(points) != n:
        raise ValueError('轨迹样本未对齐，无法保存本次发车检查点')
    old = db.execute('SELECT samples,header,legacy_source FROM runs WHERE id=?', (key,)).fetchone()
    if importing and old:
        old_header = json.loads(old[1])
        # Other tabs or ports may already have imported this run. Never overwrite a
        # live record, or a newer/completed import with an old browser checkpoint.
        fresher = (old[2] is not None and old_header.get('status') == 'recording'
                   and old_header.get('startedAt') == header['startedAt'] and n >= old[0]
                   and ((n > old[0]) or str(header.get('checkpointAt') or '') > str(old_header.get('checkpointAt') or '')
                        or header['status'] != 'recording'))
        if not fresher:
            return {'id': key, 'samples': old[0], 'imported': False}
        saved = db.execute('SELECT points FROM paths WHERE id=? ORDER BY start', (key,))
        offset = 0
        for chunk, in saved:
            a = json.loads(chunk)
            if a != points[offset:offset + len(a)]:
                raise ValueError('旧轨迹与项目中同编号记录不一致，两份原记录均保留')
            offset += len(a)
        db.execute('DELETE FROM paths WHERE id=?', (key,))
        db.execute('DELETE FROM runs WHERE id=?', (key,))
        old = None

    count = old[0] if old else 0
    if start > count:
        raise ValueError('发车记录缺少较早的轨迹块')
    if old and start < count:
        saved = db.execute('SELECT points FROM paths WHERE id=? AND start=?', (key, start)).fetchone()
        if points and (saved is None or json.loads(saved[0]) != points):
            raise ValueError('发车轨迹与已保存的块冲突')
        return {'id': key, 'samples': count, 'imported': False}  # retry, never rewind header
    if old:
        old_header = json.loads(old[1])
        if old_header['startedAt'] != header['startedAt']:
            raise ValueError('发车编号与既有记录重复')
        if old_header['status'] != 'recording':
            if n == count:
                return {'id': key, 'samples': count, 'imported': False}
            raise ValueError('不能向已结束的发车追加轨迹')
        if n == count and str(header.get('checkpointAt') or '') < str(old_header.get('checkpointAt') or ''):
            return {'id': key, 'samples': count, 'imported': False}
    if points and count:
        last = db.execute('SELECT last_t FROM paths WHERE id=? ORDER BY start DESC LIMIT 1', (key,)).fetchone()
        if not last or points[0][0] <= last[0]:
            raise ValueError('轨迹块时间不连续')
    db.execute('''INSERT INTO runs(id,started,samples,header,legacy_source) VALUES(?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET samples=excluded.samples,header=excluded.header,legacy_source=excluded.legacy_source''',
               (key, header['startedAt'], n, body, str(scope)[:120] if importing else None))
    if points:
        db.execute('INSERT INTO paths(id,start,points,last_t) VALUES(?,?,?,?)', (key, start, data, points[-1][0]))
    return {'id': key, 'samples': n, 'imported': importing}


def dispatch(root, scope, payload):
    """The server supplies root and scope; clients supply data, never file paths."""
    op = payload.get('op') if isinstance(payload, dict) else None
    if op not in ('list', 'archive', 'read', 'save', 'import'):
        raise ValueError('未知的发车记录操作')
    with closing(_open(root)) as db:
        db.execute('BEGIN' if op in ('list', 'archive', 'read') else 'BEGIN IMMEDIATE')
        try:
            if op == 'list':
                rows, imported = [], []
                for header, source in db.execute('SELECT header,legacy_source FROM runs ORDER BY started DESC,id DESC'):
                    row = json.loads(header)
                    rows.append(row)
                    if source is not None:
                        imported.append(row['id'])
                result = {'rows': rows, 'imported': imported}
            elif op == 'archive':
                result = {'rows': [json.loads(r) for r, in db.execute('SELECT header FROM runs ORDER BY started DESC,id DESC')],
                          'chunks': [{'id': i, 'start': k, 'points': json.loads(v)}
                                     for i, k, v in db.execute('SELECT id,start,points FROM paths ORDER BY id,start')]}
            elif op == 'read':
                key = payload.get('id')
                if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', key):
                    raise ValueError('发车记录编号无效')
                h = db.execute('SELECT header FROM runs WHERE id=?', (key,)).fetchone()
                points = []
                if h:
                    for start, packed in db.execute('SELECT start,points FROM paths WHERE id=? ORDER BY start', (key,)):
                        if start != len(points):
                            raise ValueError('项目中的轨迹缺块，旧记录应当保留')
                        points.extend(json.loads(packed))
                result = {'header': json.loads(h[0]) if h else None, 'points': points}
            else:
                result = _save(db, payload, op == 'import', scope)
            db.commit()
            return result
        except BaseException:
            db.rollback()
            raise
