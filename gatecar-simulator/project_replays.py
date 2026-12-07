"""Replay library shared by the local GateCar services. Photos, favorites and
their retention decisions commit together; no recording is stored in a browser profile."""
import base64
import binascii
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import time
import uuid
import zlib

LIMIT = 20
MAX_BYTES = 52 * 1024 * 1024
MAX_HEAD = 8 * 1024 * 1024


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def _id(value):
    if not isinstance(value, str) or not (1 <= len(value) <= 160) or any(ord(c) < 32 for c in value):
        raise ValueError('回放编号无效')
    return value


def _mode(value):
    if value not in ('vision', 'gate'):
        raise ValueError('回放模式无效')
    return value


def _time(row):
    for key in ('endedAt', 'startedAt'):
        value = row.get(key)
        if type(value) in (int, float):
            return value
        if isinstance(value, str):
            try:
                d = datetime.fromisoformat(value.replace('Z', '+00:00'))
                if d.tzinfo is None:
                    d = d.replace(tzinfo=timezone.utc)
                return d.timestamp() * 1000
            except (ValueError, OverflowError, OSError):
                pass
    return -1e99


def _prepared(p):
    raw, rec = p.get('summary'), p.get('record')
    if not isinstance(raw, dict) or not isinstance(rec, dict) or len(_json(raw).encode()) > 32768:
        raise ValueError('无效的回放摘要')
    row = {k: raw[k] for k in ('id', 'mode', 'course', 'courseName', 'preset', 'label', 'startedAt',
                               'endedAt', 'status', 'targetMps', 'duration', 'frameCount', 'favorite') if k in raw}
    ident, mode = _id(row.get('id')), _mode(row.get('mode'))
    if any(isinstance(v, (dict, list)) for v in row.values()) or type(row.get('favorite', False)) is not bool:
        raise ValueError('回放摘要包含无效字段')
    head, chunks = rec.get('head'), rec.get('chunks')
    if (rec.get('id') != ident or rec.get('format') != 1 or rec.get('codec') not in ('gzip', 'json')
            or not isinstance(head, dict) or not isinstance(head.get('meta'), dict) or head['meta'].get('id') != ident
            or not all(isinstance(head.get(k), list) for k in ('configs', 'controllers', 'events', 'transitions'))
            or not isinstance(chunks, list) or not 1 <= len(chunks) <= 4096):
        raise ValueError('回放画面或格式无效')
    header = _json(head).encode()
    if len(header) > MAX_HEAD:
        raise ValueError('回放元数据过大')
    total = 0
    out = []
    for s in chunks:
        if not isinstance(s, str) or len(s) > (MAX_BYTES - total + 2) // 3 * 4:
            raise ValueError('回放超过 52 MiB')
        try:
            chunk = base64.b64decode(s, validate=True)
        except (binascii.Error, ValueError) as e:
            raise ValueError('回放分块编码无效') from e
        total += len(chunk)
        if total > MAX_BYTES or not chunk:
            raise ValueError('回放分块为空或超过 52 MiB')
        out.append(chunk)
    row.update(persistent=True, bytes=total)
    return ident, mode, row, zlib.compress(header, 1), rec['codec'], out


def _db(root):
    path = Path(root) / 'replays'
    path.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path / 'replays.sqlite3', timeout=15, isolation_level=None)
    try:
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA temp_store=MEMORY')
        db.executescript('''
          CREATE TABLE IF NOT EXISTS summaries(
            id TEXT PRIMARY KEY, mode TEXT NOT NULL, saved REAL NOT NULL, favorite INTEGER NOT NULL, data TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS library_time ON summaries(mode,favorite,saved DESC,id DESC);
          CREATE TABLE IF NOT EXISTS heads(id TEXT PRIMARY KEY REFERENCES summaries ON DELETE CASCADE, codec TEXT NOT NULL, data BLOB NOT NULL);
          CREATE TABLE IF NOT EXISTS chunks(id TEXT REFERENCES heads ON DELETE CASCADE, part INTEGER, data BLOB NOT NULL, PRIMARY KEY(id,part));
          CREATE TABLE IF NOT EXISTS seen(id TEXT PRIMARY KEY, origin TEXT);
          CREATE TABLE IF NOT EXISTS transfers(token TEXT PRIMARY KEY,id TEXT NOT NULL,expires REAL NOT NULL,summary TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS transferring ON transfers(id);
          CREATE TABLE IF NOT EXISTS transfer_heads(token TEXT PRIMARY KEY REFERENCES transfers ON DELETE CASCADE,
            summary TEXT,codec TEXT,data BLOB);
          CREATE TABLE IF NOT EXISTS transfer_chunks(token TEXT REFERENCES transfers ON DELETE CASCADE,
            part INTEGER,data BLOB,PRIMARY KEY(token,part));
        ''')
        return db
    except BaseException:
        db.close()
        raise


def _rows(db, mode=None):
    sql = 'SELECT data,favorite FROM summaries'
    args = []
    if mode is not None:
        sql += ' WHERE mode=?'
        args.append(_mode(mode))
    return [dict(json.loads(data), favorite=bool(fav)) for data, fav in
            db.execute(sql + ' ORDER BY saved DESC,id DESC', args)]


def _preserve_transfers(db, ident):
    # Usually there are no outstanding handoffs, so nothing is copied. If a
    # different tab prunes/replaces this exact recording between disk readback
    # and browser commit, preserve its verified disk copy until acknowledgement.
    for token, in db.execute('SELECT token FROM transfers WHERE id=? AND NOT EXISTS '
                             '(SELECT 1 FROM transfer_heads WHERE token=transfers.token)', (ident,)).fetchall():
        db.execute('INSERT INTO transfer_heads SELECT t.token,t.summary,h.codec,h.data FROM transfers t JOIN heads h '
                   'ON h.id=t.id WHERE t.token=?', (token,))
        db.execute('INSERT INTO transfer_chunks SELECT ?,part,data FROM chunks WHERE id=?', (token,ident))


def _trim(db, mode):
    n, pins = db.execute('SELECT count(*),coalesce(sum(favorite),0) FROM summaries WHERE mode=?', (mode,)).fetchone()
    drop = [r[0] for r in db.execute('SELECT id FROM summaries WHERE mode=? AND favorite=0 '
                                     'ORDER BY saved DESC,id DESC LIMIT -1 OFFSET ?', (mode, max(0, LIMIT - pins)))]
    for ident in drop:
        _preserve_transfers(db, ident)
        db.execute('DELETE FROM summaries WHERE id=?', (ident,))
    return dict(before=n, favorites=pins, kept=n-len(drop), limit=LIMIT, removedIds=drop)


def dispatch(root, scope, payload):
    if not isinstance(payload, dict):
        raise ValueError('需要回放操作')
    op = payload.get('op')
    if op not in ('list', 'load', 'verify', 'finish-transfer', 'save', 'favorite', 'remove', 'prune', 'known', 'import'):
        raise ValueError('无效的回放操作')
    prepared = _prepared(payload) if op in ('save', 'import') else None
    with closing(_db(root)) as db, db:
        # Reads are consistent snapshots; a mutation serializes across threads AND server processes.
        writing = op not in ('list', 'load', 'known') and not (op == 'verify' and payload.get('transfer') is not True)
        db.execute('BEGIN IMMEDIATE' if writing else 'BEGIN')
        if writing:
            db.execute('DELETE FROM transfers WHERE expires<?', (time.time(),))
        if op == 'finish-transfer':
            db.execute('DELETE FROM transfers WHERE token=?', (_id(payload.get('token')),))
            return {}
        if op == 'list':
            return _rows(db, payload.get('mode'))
        if op == 'known':
            ids = payload.get('ids')
            if not isinstance(ids, list) or len(ids) > 500:
                raise ValueError('历史迁移编号过多')
            return [i for i in ids if db.execute('SELECT 1 FROM seen WHERE id=?', (_id(i),)).fetchone()]
        if op == 'prune':
            return _trim(db, _mode(payload.get('mode')))
        if op in ('load', 'verify'):
            ident = _id(payload.get('id'))
            head = db.execute('SELECT codec,data FROM heads WHERE id=?', (ident,)).fetchone()
            if not head:
                return None
            record = dict(id=ident, format=1, codec=head[0], head=json.loads(zlib.decompress(head[1])),
                          chunks=[base64.b64encode(r[0]).decode('ascii') for r in
                                  db.execute('SELECT data FROM chunks WHERE id=? ORDER BY part', (ident,))])
            if op == 'verify':
                data, fav = db.execute('SELECT data,favorite FROM summaries WHERE id=?', (ident,)).fetchone()
                proof = dict(record=record, summary=dict(json.loads(data), favorite=bool(fav)))
                if payload.get('transfer') is True:
                    token, expires = uuid.uuid4().hex, time.time()+300
                    db.execute('INSERT INTO transfers VALUES (?,?,?,?)', (token,ident,expires,_json(proof['summary'])))
                    proof.update(token=token, expires=round(expires*1000))
                return proof
            return record
        if op == 'remove':
            ident = _id(payload.get('id'))
            _preserve_transfers(db, ident)
            db.execute('INSERT OR IGNORE INTO seen VALUES (?,?)', (ident, scope))
            db.execute('DELETE FROM summaries WHERE id=?', (ident,))
            return {}
        if op == 'favorite':
            ident, favorite = _id(payload.get('id')), payload.get('favorite')
            if type(favorite) is not bool:
                raise ValueError('收藏设置无效')
            record = db.execute('SELECT mode,data FROM summaries WHERE id=?', (ident,)).fetchone()
            if not record:
                return None
            db.execute('UPDATE summaries SET favorite=? WHERE id=?', (favorite, ident))
            drop = [] if favorite else _trim(db, record[0])['removedIds']
            return dict(json.loads(record[1]), favorite=favorite, persistent=ident not in drop, removedIds=drop)
        ident, mode, row, head, codec, chunks = prepared
        importing = op == 'import'
        if importing and db.execute('SELECT 1 FROM seen WHERE id=?', (ident,)).fetchone():
            return dict(already=True)
        old = db.execute('SELECT favorite,mode FROM summaries WHERE id=?', (ident,)).fetchone()
        if old and old[1] != mode:
            raise ValueError('回放模式与现有记录不一致')
        fav = payload.get('favorite', row.get('favorite', False) if importing or not old else bool(old[0]))
        if type(fav) is not bool:
            raise ValueError('收藏设置无效')
        row['favorite'] = fav
        if old:
            _preserve_transfers(db, ident)
        db.execute('INSERT INTO summaries VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET '
                   'saved=excluded.saved,favorite=excluded.favorite,data=excluded.data',
                   (ident, mode, _time(row), fav, _json(row)))
        db.execute('INSERT OR IGNORE INTO seen VALUES (?,?)', (ident, scope))
        # Merely importing old data must never cause retention to delete another recording.
        drop = [] if importing else _trim(db, mode)['removedIds']
        if ident in drop:
            return dict(summary=dict(row, persistent=False, retentionBlocked=True),
                        removedIds=[i for i in drop if i != ident or old])
        db.execute('DELETE FROM heads WHERE id=?', (ident,))
        db.execute('INSERT INTO heads VALUES (?,?,?)', (ident, codec, head))
        db.executemany('INSERT INTO chunks VALUES (?,?,?)', ((ident, i, b) for i,b in enumerate(chunks)))
        return dict(summary=row, removedIds=drop)
