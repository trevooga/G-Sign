"""Private stdin/stdout adapter. No credentials in argv, files or diagnostics."""
import contextlib
import io
import json
import logging
import sys
import time

logging.disable(logging.CRITICAL)


def not_found(exc):
    return 'NotFound' in type(exc).__name__ or getattr(getattr(exc, 'response', None), 'status_code', 0) == 404


def find_owned_plan(api, req):
    wid = int(req.get('workout_id') or 0)
    marker = req['marker']
    if not wid:
        complete = False
        for start in range(0, 4000, 200):
            rows = api.get_workouts(start=start, limit=200, my_workouts_only=True)
            for w in rows:
                if w.get('workoutName') == req.get('lookup_name') or marker in (w.get('description') or ''):
                    full = api.get_workout_by_id(w['workoutId'])
                    if marker in (full.get('description') or ''):
                        wid = int(w['workoutId'])
                        break
            if wid or len(rows) < 200:
                complete = True
                break
            time.sleep(1)
        if not complete:
            return {'error': 'library_limit'}
    exists = False
    if wid:
        try:
            full = api.get_workout_by_id(wid)
            if marker not in (full.get('description') or ''):
                return {'error': 'ownership'}
            exists = True
        except Exception as exc:
            if not not_found(exc):
                raise
    return {'workout_id': wid if exists else 0}


def delete_plan(api, req):
    owned = find_owned_plan(api, req)
    if 'error' in owned:
        return owned
    wid = owned['workout_id'] or req.get('workout_id')
    sid = req.get('schedule_id')
    if sid:
        try:
            scheduled = api.get_scheduled_workout_by_id(sid)
            scheduled_wid = (scheduled.get('workout') or {}).get('workoutId') or scheduled.get('workoutId')
            if str(scheduled_wid) != str(wid):
                return {'error': 'ownership'}
            api.unschedule_workout(sid)
        except Exception as exc:
            if not not_found(exc):
                raise
    if owned['workout_id']:
        try:
            api.delete_workout(wid)
        except Exception as exc:
            if not not_found(exc):
                raise
    return {'deleted': True}


def run(req, factory=None):
    if factory is None:
        from garminconnect import Garmin
        factory = Garmin
    action = req['action']
    api = factory(return_on_mfa=True)
    result = {}
    try:
        if action == 'login':
            api = factory(req['email'], req['password'], return_on_mfa=True)
            status, state = api.login()
            if status == 'needs_mfa':
                return {'mfa': state}
        elif action == 'mfa':
            api.resume_login(req['mfa'], req['code'])
        else:
            api.client.loads(req['tokens'])
        if action in ('login', 'mfa'):
            if not json.loads(api.client.dumps()).get('di_token'):
                raise RuntimeError('unsupported session')
            if not api.profile_id or int(api.profile_id) <= 0:
                raise RuntimeError('missing account identity')
            result['account'] = str(api.profile_id)
        elif action == 'sleep':
            raw = api.get_sleep_data(req['date'])
            levels = raw.get('sleepLevels') or []
            if not isinstance(levels, list) or len(levels) > 10000:
                raise ValueError('sleep levels limit')
            result['sleep'] = {'dailySleepDTO': raw.get('dailySleepDTO') or {}, 'sleepLevels': levels}
        elif action == 'verify':
            result.update(find_owned_plan(api, req))
        elif action == 'delete':
            result.update(delete_plan(api, req))
        elif action == 'devices':
            result['devices'] = [{'id': str(d['deviceId']), 'name': str(d.get('displayName') or d.get('productDisplayName') or 'Garmin')} for d in api.get_devices() if d.get('deviceId')]
        elif action == 'publish':
            payload = req['payload']
            marker = req['marker']
            wid = req.get('workout_id', 0)
            if not wid:
                # Recover an acknowledged upload whose local save/HTTP response was lost.
                complete = False
                for start in range(0, 4000, 200):
                    rows = api.get_workouts(start=start, limit=200, my_workouts_only=True)
                    for w in rows:
                        if w.get('workoutName') in (payload['workoutName'], req.get('lookup_name')) or marker in (w.get('description') or ''):
                            full = api.get_workout_by_id(w['workoutId'])
                            if marker in (full.get('description') or ''):
                                wid = int(w['workoutId'])
                                break
                    if wid or len(rows) < 200:
                        complete = True
                        break
                    time.sleep(1)
                if not complete:
                    return {'error': 'library_limit', 'tokens': api.client.dumps()}
            if wid:
                # Never replace a workout that no longer carries our ownership marker.
                old = api.get_workout_by_id(wid)
                if marker not in (old.get('description') or ''):
                    return {'error': 'ownership', 'tokens': api.client.dumps()}
                result['workout_id'] = int(api.update_workout(wid, payload)['workoutId'])
            else:
                result['workout_id'] = int(api.upload_workout(payload)['workoutId'])
        elif action == 'schedule':
            wid = req['workout_id']
            existing = api.get_scheduled_workouts_by_period(req['date'], req['date'])
            found = next((w for w in existing if str((w.get('workout') or {}).get('workoutId') or w.get('workoutId')) == str(wid)), None)
            if found:
                result['schedule_id'] = int(found.get('workoutScheduleId') or found.get('scheduleId') or 0)
            elif req.get('schedule_id'):
                api.reschedule_workout(req['schedule_id'], req['date'])
                result['schedule_id'] = req['schedule_id']
            else:
                r = api.schedule_workout(wid, req['date'])
                result['schedule_id'] = int(r.get('workoutScheduleId') or r.get('scheduleId') or 0)
            if not result.get('schedule_id'):
                raise RuntimeError('missing calendar acknowledgement')
        elif action == 'queue':
            did, wid = str(req['device_id']), str(req['workout_id'])
            devices = api.get_devices()
            if did not in [str(d.get('deviceId')) for d in devices]:
                return {'error': 'device', 'tokens': api.client.dumps()}
            messages = api.get_device_messages().get('messages', [])
            pending = any(m.get('messageStatus', 'new') in ('new', 'queued', 'pending') and str(m.get('deviceId')) == did and str((m.get('metaData') or {}).get('metaDataId')) == wid for m in messages)
            # Pending messages reference the current FIT at this workout ID.
            if not pending:
                api.push_workout_to_device(int(wid), int(did))
            result['queued'] = True
        else:
            if action not in ('login', 'mfa'):
                raise ValueError('action')
    except Exception as exc:
        name = type(exc).__name__
        code = getattr(getattr(exc, 'response', None), 'status_code', 0)
        if 'TooManyRequests' in name or code in (427, 429):
            result['error'] = 'rate_limit'
        elif 'Authentication' in name or code in (401, 403):
            result['error'] = 'auth'
        elif 'Consent' in name:
            result['error'] = 'consent'
        else:
            result['error'] = 'upstream'
    # Persist refreshed tokens even if a later request failed. Never log exception text.
    try:
        tokens = api.client.dumps()
        if json.loads(tokens).get('di_token'):
            result['tokens'] = tokens
    except Exception:
        pass
    return result


def main():
    try:
        req = json.loads(sys.stdin.buffer.read(1024 * 1024))
        # Third-party prints must not corrupt protocol or expose secrets in server logs.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            result = run(req)
    except Exception:
        result = {'error': 'bridge'}
    sys.stdout.write(json.dumps(result, allow_nan=False))


if __name__ == '__main__':
    main()
