/** 自动更新检查：网页版不弹窗；安卓/Windows 原生壳按“已安装壳版本”检查。
 * 原生壳加载线上站点，所以不能再用本地 version.json 对比；
 * 改为在 localStorage 中记录当前已安装的原生壳版本。
 */
const ONLINE_VERSION_URL = 'https://uninterested-quail-d3c464e91c55c-1333907607.tcloudbaseapp.com/version.json';

const APK_VERSION_KEY = 'ledger.installedAndroidVersion';
const WINDOWS_VERSION_KEY = 'ledger.installedWindowsVersion';

function compareVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function showUpdateDialog(info) {
  if (document.getElementById('update-dialog')) return;
  const overlay = document.createElement('div');
  overlay.id = 'update-dialog';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(38,36,31,.42);z-index:9999;display:grid;place-items:center;padding:24px';
  overlay.innerHTML = `
    <div style="background:var(--card);border-radius:var(--radius);padding:26px;max-width:360px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.18)">
      <div style="font-size:18px;font-weight:650;margin-bottom:8px">发现新版本</div>
      <div style="font-size:14px;color:var(--ink-2);line-height:1.7;margin-bottom:6px">当前版本 ${esc(info.local)}，最新版本 ${esc(info.remote)}</div>
      ${info.note ? `<div style="font-size:13px;color:var(--ink-2);line-height:1.7;margin-bottom:16px;background:var(--bg);padding:10px 12px;border-radius:10px">${esc(info.note)}</div>` : '<div style="margin-bottom:16px"></div>'}
      <div style="font-size:13px;color:var(--ink-2);line-height:1.7;margin-bottom:18px">下载后打开安装即可，账目数据都在云端，不会丢失。</div>
      <div style="display:flex;gap:10px">
        <button id="update-later" style="flex:1;padding:12px;border:1px solid var(--line);background:var(--card);border-radius:10px;font-size:14px">稍后再说</button>
        <button id="update-now" style="flex:1;padding:12px;border:0;background:var(--accent);color:#fff;border-radius:10px;font-size:14px">立即下载</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('#update-later').onclick = () => overlay.remove();
  overlay.querySelector('#update-now').onclick = () => {
    if (info.storageKey && info.remote) localStorage.setItem(info.storageKey, info.remote);
    overlay.remove();
    const url = info.downloadUrl || ONLINE_VERSION_URL;
    window.open(url, '_blank');
  };
}

function detectPlatform() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) {
    return {
      storageKey: APK_VERSION_KEY,
      versionField: 'androidVersion',
      urlField: 'androidUrl'
    };
  }
  if (/Windows/i.test(ua)) {
    return {
      storageKey: WINDOWS_VERSION_KEY,
      versionField: 'windowsVersion',
      urlField: 'windowsUrl'
    };
  }
  return null;
}

export async function checkUpdate() {
  try {
    const platform = detectPlatform();
    if (!platform) return;

    const remoteRes = await fetch(ONLINE_VERSION_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!remoteRes.ok) return;
    const remote = await remoteRes.json();

    const remoteVersion = remote[platform.versionField] || remote.version;
    if (!remoteVersion) return;

    const installed = localStorage.getItem(platform.storageKey);
    if (!installed) {
      localStorage.setItem(platform.storageKey, remoteVersion);
      return;
    }

    if (compareVersion(remoteVersion, installed) > 0) {
      setTimeout(() => showUpdateDialog({
        local: installed,
        remote: remoteVersion,
        note: remote.note || '',
        downloadUrl: remote[platform.urlField] || '',
        storageKey: platform.storageKey
      }), 1200);
    }
  } catch (e) {
    // 更新检查失败不影响正常使用，静默即可
  }
}
