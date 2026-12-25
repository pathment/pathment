'use strict';

/**
 * The phone app asks this on launch and stops an old version when told to, so a
 * wrong answer either locks everybody out or lets a broken release carry on.
 */

const request = require('supertest');
const app = require('../../src/index');
const { minimumAndroidVersion } = require('../../src/config/mobileApp');

const ask = (headers = {}) => request(app).get('/api/public/app-version').set(headers);

describe('the oldest supported phone app', () => {
  afterEach(() => {
    delete process.env.MOBILE_MIN_ANDROID_VERSION;
    jest.restoreAllMocks();
  });

  it('supports every version when nothing is set', async () => {
    const res = await ask().expect(200);
    expect(res.body.data).toEqual({ android: { minimumVersion: null } });
  });

  it('names the version that was set, to somebody who is not signed in', async () => {
    process.env.MOBILE_MIN_ANDROID_VERSION = ' 1.3.0 ';
    const res = await ask().expect(200);
    expect(res.body.data.android.minimumVersion).toBe('1.3.0');
  });

  it('answers a phone whose last workspace no longer exists', async () => {
    process.env.MOBILE_MIN_ANDROID_VERSION = '1.3.0';
    const res = await ask({ 'X-Pathment-Workspace': 'closed-long-ago' }).expect(200);
    expect(res.body.data.android.minimumVersion).toBe('1.3.0');
  });

  it.each(['1.3', 'v1.3.0', 'latest', '1.3.0-beta', '13'])('ignores %s and says so', (value) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.MOBILE_MIN_ANDROID_VERSION = value;
    expect(minimumAndroidVersion()).toBeNull();
    expect(minimumAndroidVersion()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
