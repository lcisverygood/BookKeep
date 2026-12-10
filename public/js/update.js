/** 自动更新检查：网页版不弹窗；安卓/Windows 原生壳按“已安装壳版本”检查。
 * 原生壳加载线上站点，所以不能再用本地 version.json 对比；
 * 改为在 localStorage 中记录当前已安装的原生壳版本。
 *
 * 对外提供：
 *  - checkUpdate()            启动时自动检查（有更新才延迟弹窗）
 *  - getVersionInfo()         同步读取“当前版本”（供设置页展示）
 *  - checkUpdateWithResult()  手动检查，返回结构化结果（供设置页按钮）
 *  - openDownload(url)        打开下载地址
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

function detectPlatform() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) {
    return {
      id: 'android', label: '安卓手机 App', storageKey: APK_VERSION_KEY,
      versionField: 'androidVersion', urlField: 'androidUrl'
    };
  }
  if (/Windows/i.test(ua)) {
    return {
      id: 'windows', label: 'Windows 电脑版', storageKey: WINDOWS_VERSION_KEY,
      versionField: 'windowsVersion', urlField: 'windowsUrl'
    };
  }
  return null;
}

function readInstalled(platform) {
  return localStorage.getItem(platform.storageKey) || '';
}

async function fetchRemoteVersion() {
  const res = await fetch(ONLINE_VERSION_URL + '?t=' + Date.now(), { cache: 'no-store' });
  if (!res.ok) throw new Error('无法连接版本服务器');
  const data = await res.json();
  if (!data || typeof data !== 'object') throw new Error('版本信息格式错误');
  return data;
}

/** 同步读取当前版本信息（设置页初始展示，不联网） */
export function getVersionInfo() {
  const p = detectPlatform();
  if (!p) return { platform: 'web', label: '网页版', current: '网页版（自动更新）' };
  return { platform: p.id, label: p.label, current: readInstalled(p) || '未记录' };
}

/** 手动检查更新：始终返回结构化结果，不自动弹窗 */
export async function checkUpdateWithResult() {
  const p = detectPlatform();
  if (!p) {
    return {
      ok: true, platform: 'web', hasUpdate: false,
      current: '网页版', remote: '',
      message: '当前是网页版，每次打开都会自动加载最新版本，无需安装。'
    };
  }
  try {
    const data = await fetchRemoteVersion();
    const remote = String(data[p.versionField] || data.version || '').trim();
    if (!remote) throw new Error('线上版本信息不完整');

    let local = readInstalled(p);
    if (!local) {
      localStorage.setItem(p.storageKey, remote);
      return {
        ok: true, hasUpdate: false, current: remote, remote,
        note: data.note || '',
        message: '已记录当前版本 ' + remote + '，暂时没有新版本。'
      };
    }
    const hasUpdate = compareVersion(remote, local) > 0;
    return {
      ok: true, hasUpdate, current: local, remote,
      note: data.note || '',
      downloadUrl: hasUpdate ? (data[p.urlField] || '') : '',
      message: hasUpdate ? ('发现新版本 ' + remote) : ('已是最新版本 ' + local)
    };
  } catch (e) {
    return { ok: false, hasUpdate: false, message: '检查失败：' + (e && e.message ? e.message : '网络错误') };
  }
}

export function openDownload(url) {
  if (!url) return false;
  window.open(url, '_blank');
  return true;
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
    openDownload(info.downloadUrl || ONLINE_VERSION_URL);
  };
}

/** 启动时自动检查：有更新才延迟弹窗，失败静默 */
export async function checkUpdate() {
  try {
    const r = await checkUpdateWithResult();
    if (!r.ok || !r.hasUpdate) return;
    setTimeout(() => showUpdateDialog({
      local: r.current,
      remote: r.remote,
      note: r.note,
      downloadUrl: r.downloadUrl,
      storageKey: r.platform === 'android' ? APK_VERSION_KEY : WINDOWS_VERSION_KEY
    }), 1200);
  } catch (e) {
    // 更新检查失败不影响正常使用
  }
}
