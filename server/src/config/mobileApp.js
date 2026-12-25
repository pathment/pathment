/**
 * The oldest phone app this API still supports.
 *
 * An app older than this shows "Update to keep going" and nothing else, so the
 * value is for a release that is broken or unsafe, not for every release. The
 * app asks for the ordinary updates itself, through Google Play.
 *
 * Set MOBILE_MIN_ANDROID_VERSION to a version people can already install. Unset
 * means every version is supported, and so does a value that is not a version: a
 * typo in a config var must not lock everybody out.
 */
const VERSION = /^\d+\.\d+\.\d+$/;

let warnedAbout = null;

// Read per request, not at load, so a test or a restart-free host sees a change.
function minimumAndroidVersion() {
  const value = (process.env.MOBILE_MIN_ANDROID_VERSION || '').trim();
  if (!value) return null;
  if (VERSION.test(value)) return value;
  if (warnedAbout !== value) {
    warnedAbout = value;
    console.warn(`[mobile] MOBILE_MIN_ANDROID_VERSION "${value}" is not like 1.3.0, so it is ignored`);
  }
  return null;
}

module.exports = { minimumAndroidVersion };
