/**
 * The one piece of front-end code this plugin needs: a classic script injected
 * at the top of `<head>`, before the module bundle, which fixes the two things
 * a plain-HTTP LAN origin breaks.
 *
 * 1. `connection.isLoopback`
 *    DSH derives it as
 *    `transport?.ownsHost === true || isLoopbackHostname(location.hostname)`.
 *    On `http://10.30.154.16:7788` both halves are false, so the settings
 *    document controller never mounts: Settings, credentials, agent presets and
 *    artifacts are all unavailable even though the API itself works. Declaring
 *    `ownsHost` restores them. This is a rendering decision, not an
 *    authorization one — the server still gates every request.
 *
 * 2. `crypto.randomUUID`
 *    It only exists in a secure context. `http://<lan-ip>` is not one, and the
 *    official bundle calls it on boot, which otherwise leaves a blank page.
 *
 * Loopback origins return immediately, so the desktop window is untouched.
 *
 * @module @local/dsh-lan-access/client-script
 */

/** Global read by the injected script (also the marker used to verify injection). */
export const PLUGIN_GLOBAL = '__DSH_PLUGIN_LAN_ACCESS__'

/**
 * Runs in the page. Written as a real function and serialized with
 * `toString()`, so the source lives in ordinary JavaScript instead of inside an
 * escaped template literal.
 */
function lanAccessBoot() {
  var w = window
  var loc = w.location
  var host = loc && loc.hostname ? loc.hostname : ''

  // The desktop window and anything else already on loopback keep the exact
  // behaviour they had before this plugin was installed.
  if (host === '' || host === 'localhost' || host === '[::1]' || host === '::1') return
  if (/^127(\.\d{1,3}){3}$/.test(host)) return

  try {
    var cryptoObj = w.crypto
    if (cryptoObj && typeof cryptoObj.randomUUID !== 'function' && typeof cryptoObj.getRandomValues === 'function') {
      cryptoObj.randomUUID = function () {
        var b = cryptoObj.getRandomValues(new Uint8Array(16))
        b[6] = (b[6] & 15) | 64
        b[8] = (b[8] & 63) | 128
        var s = ''
        for (var i = 0; i < 16; i++) s += (b[i] + 256).toString(16).slice(1)
        return s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20)
      }
    }
  } catch (e) {}

  // Must land before dsh-client-connection's boot entry reads it.
  try {
    if (w.__DSH_TRANSPORT__ === undefined || w.__DSH_TRANSPORT__ === null) w.__DSH_TRANSPORT__ = {}
    w.__DSH_TRANSPORT__.ownsHost = true
  } catch (e) {}
}

/**
 * Build the text to inject. Kept free of `</script` so it can sit inside a
 * `<script>` element verbatim.
 *
 * @param {{ lanOrigin: string }} config
 * @returns {string}
 */
export function buildClientScript(config) {
  return (
    '(function(){try{' +
    `window[${JSON.stringify(PLUGIN_GLOBAL)}]=${JSON.stringify(config)};` +
    `(${lanAccessBoot.toString()})();` +
    '}catch(e){}})();'
  )
}
