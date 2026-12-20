import importlib.util
import json
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('bridge', Path(__file__).parents[1] / 'internal/connect/bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class Client:
    def __init__(self):
        self.token = 'fresh-session'
    def loads(self, value):
        self.token = value
    def dumps(self):
        return json.dumps({'di_token': self.token})


class Fake:
    def __init__(self, *args, **kwargs):
        self.client = Client()
        self.profile_id = 123
        self.calls = []
        self.remote = []
        self.messages = []
        self.scheduled = []
    def login(self):
        return 'needs_mfa', {'cookies': 'secret'}
    def resume_login(self, state, code):
        assert state['cookies'] == 'secret' and code == '123456'
    def get_workouts(self, **kwargs):
        return self.remote
    def get_workout_by_id(self, wid):
        return {'workoutId': wid, 'description': 'G-Sign ref:abc'}
    def update_workout(self, wid, payload):
        self.calls.append(('update', wid))
        return {'workoutId': wid}
    def upload_workout(self, payload):
        self.calls.append(('create', payload))
        return {'workoutId': 99}
    def get_devices(self):
        return [{'deviceId': 42, 'displayName': 'Test watch'}]
    def get_device_messages(self):
        return {'messages': self.messages}
    def push_workout_to_device(self, wid, did):
        self.calls.append(('push', wid, did))
    def get_scheduled_workouts_by_period(self, start, end):
        return self.scheduled
    def schedule_workout(self, wid, date):
        self.calls.append(('schedule', wid))
        return {'workoutScheduleId': 321}
    def reschedule_workout(self, sid, date):
        self.calls.append(('reschedule', sid))


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.api = Fake()
    def run_action(self, action, **kwargs):
        return bridge.run({'action': action, 'tokens': 'saved-session', **kwargs}, lambda *a, **k: self.api)
    def test_mfa_is_resumable_and_tokens_returned(self):
        pending = self.run_action('login', email='fake@example.test', password='not-real')
        self.assertIn('mfa', pending)
        done = self.run_action('mfa', mfa=pending['mfa'], code='123456')
        self.assertEqual(done['account'], '123')
        self.assertIn('tokens', done)
    def test_lost_upload_response_recovers_original_workout(self):
        self.api.remote = [{'workoutId': 99, 'workoutName': 'Original name'}]
        result = self.run_action('publish', marker='G-Sign ref:abc', lookup_name='Original name', payload={'workoutName': 'Edited name'})
        self.assertEqual(result['workout_id'], 99)
        self.assertEqual(self.api.calls, [('update', 99)])
    def test_lost_schedule_response_does_not_duplicate_calendar(self):
        self.api.scheduled = [{'workoutScheduleId': 321, 'workout': {'workoutId': 99}}]
        result = self.run_action('schedule', workout_id=99, date='2026-12-15')
        self.assertEqual(result['schedule_id'], 321)
        self.assertEqual(self.api.calls, [])
    def test_pending_queue_is_not_duplicated_and_device_is_checked(self):
        self.api.messages = [{'deviceId': 42, 'metaData': {'metaDataId': 99}}]
        self.assertTrue(self.run_action('queue', device_id='42', workout_id=99)['queued'])
        self.assertEqual(self.api.calls, [])
        result = self.run_action('queue', device_id='777', workout_id=99)
        self.assertEqual(result['error'], 'device')
        self.assertEqual(self.api.calls, [])
    def test_sleep_returns_only_sleep_data_and_refreshed_session(self):
        self.api.get_sleep_data = lambda date: {'dailySleepDTO': {'sleepTimeSeconds': 12345}, 'sleepLevels': [{'activityLevel': 0.0}], 'unrelatedSecret': 'hidden'}
        result = self.run_action('sleep', date='2026-12-15')
        self.assertEqual(result['sleep']['dailySleepDTO']['sleepTimeSeconds'], 12345)
        self.assertNotIn('unrelatedSecret', result['sleep'])
        self.assertIn('tokens', result)

    def test_errors_do_not_expose_exception_secrets(self):
        def fail():
            raise RuntimeError('private-token must never escape')
        self.api.get_devices = fail
        result = self.run_action('devices')
        self.assertEqual(result['error'], 'upstream')
        self.assertNotIn('private-token', json.dumps(result))

    def test_verify_recovers_marker_without_mutating_garmin(self):
        self.api.remote = [{'workoutId': 99, 'workoutName': 'Run'}]
        result = self.run_action('verify', marker='G-Sign ref:abc', lookup_name='Run')
        self.assertEqual(result['workout_id'], 99)
        result = self.run_action('verify', workout_id=99, marker='wrong')
        self.assertEqual(result['error'], 'ownership')
        self.assertEqual(self.api.calls, [])

    def test_delete_is_owned_and_retry_safe(self):
        self.api.get_scheduled_workout_by_id = lambda sid: {'workout': {'workoutId': 99}}
        self.api.unschedule_workout = lambda sid: self.api.calls.append(('unschedule', sid))
        self.api.delete_workout = lambda wid: self.api.calls.append(('delete', wid))
        result = self.run_action('delete', workout_id=99, schedule_id=321, marker='G-Sign ref:abc')
        self.assertTrue(result['deleted'])
        self.assertEqual(self.api.calls, [('unschedule', 321), ('delete', 99)])
        self.api.calls.clear()
        result = self.run_action('delete', workout_id=99, marker='different-owner-marker')
        self.assertEqual(result['error'], 'ownership')
        self.assertEqual(self.api.calls, [])

    def test_missing_deleted_template_is_idempotent(self):
        class GarminConnectNotFoundError(Exception):
            pass
        def missing(wid):
            raise GarminConnectNotFoundError()
        self.api.get_workout_by_id = missing
        result = self.run_action('delete', workout_id=99, marker='G-Sign ref:abc')
        self.assertTrue(result['deleted'])
        self.assertEqual(self.api.calls, [])

    def test_failed_old_queue_does_not_count_as_pending(self):
        self.api.messages = [{'deviceId': 42, 'messageStatus': 'failed', 'metaData': {'metaDataId': 99}}]
        self.assertTrue(self.run_action('queue', device_id='42', workout_id=99)['queued'])
        self.assertEqual(self.api.calls, [('push', 99, 42)])


if __name__ == '__main__':
    unittest.main()
