import os
import uuid
import json
import sqlite3
import shutil
import tempfile
import threading
from pathlib import Path
from flask import Flask, request, jsonify, render_template, send_from_directory
from flask_cors import CORS
import yt_dlp

app = Flask(__name__)
CORS(app)

# Configuration persistence
CONFIG_FILE = Path("config.json")
DEFAULT_DIR = str(Path.home() / "Downloads" / "视频下载器")


def load_config():
    if CONFIG_FILE.exists():
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"download_dir": DEFAULT_DIR}


def save_config(config):
    try:
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(config, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


config = load_config()
DOWNLOAD_DIR = config.get("download_dir", DEFAULT_DIR)
os.makedirs(DOWNLOAD_DIR, exist_ok=True)

# In-memory task store
tasks = {}
tasks_lock = threading.Lock()


@app.route('/api/settings', methods=['GET', 'POST'])
def handle_settings():
    global DOWNLOAD_DIR
    if request.method == 'POST':
        data = request.json or {}
        new_dir = data.get('download_dir', '').strip()
        if new_dir:
            try:
                # Expand path and ensure it exists
                new_path = os.path.abspath(os.path.expanduser(new_dir))
                os.makedirs(new_path, exist_ok=True)
                DOWNLOAD_DIR = new_path
                save_config({"download_dir": DOWNLOAD_DIR})
                return jsonify({'ok': True, 'download_dir': DOWNLOAD_DIR})
            except Exception as e:
                return jsonify({'error': f'路径无效或无法创建: {str(e)}'}), 400
        return jsonify({'error': '路径不能为空'}), 400
    return jsonify({'download_dir': DOWNLOAD_DIR})


# ── Monkey-patch shutil.copy so yt-dlp can read Chrome's locked cookie DB ──
# yt-dlp calls shutil.copy() internally when extracting browser cookies.
# Chrome keeps its SQLite Cookies file locked while running, causing the copy
# to fail with PermissionError. We intercept calls targeting a file named
# 'Cookies' and use sqlite3's immutable-URI mode (which bypasses file locks)
# to do a proper logical backup instead.
import shutil as _shutil

_orig_shutil_copy = _shutil.copy


def _sqlite3_aware_copy(src, dst, **kwargs):
    src_str = str(src)
    if src_str.endswith('Cookies') or src_str.endswith('Cookies"'):
        try:
            src_conn = sqlite3.connect(f'file:{src_str}?immutable=1', uri=True)
            dst_conn = sqlite3.connect(str(dst))
            src_conn.backup(dst_conn)
            src_conn.close()
            dst_conn.close()
            return str(dst)
        except Exception:
            pass  # fall through to original copy
    return _orig_shutil_copy(src, dst, **kwargs)


_shutil.copy = _sqlite3_aware_copy  # yt-dlp uses shutil.copy via module ref


def make_progress_hook(task_id):
    def hook(d):
        with tasks_lock:
            if task_id not in tasks:
                raise Exception("user_abort")
            task = tasks[task_id]
            if d['status'] == 'downloading':
                task['status'] = 'downloading'
                task['percent'] = d.get('_percent_str', '0%').strip()
                task['speed'] = d.get('_speed_str', '').strip()
                task['eta'] = d.get('_eta_str', '').strip()
                task['downloaded'] = d.get('_downloaded_bytes_str', '').strip()
                task['total'] = d.get('_total_bytes_str', d.get('_total_bytes_estimate_str', '')).strip()
                # numeric percent for progress bar
                try:
                    raw = d.get('downloaded_bytes', 0)
                    total = d.get('total_bytes') or d.get('total_bytes_estimate') or 1
                    task['percent_num'] = round(raw / total * 100, 1)
                except Exception:
                    task['percent_num'] = 0
            elif d['status'] == 'finished':
                task['status'] = 'merging'
                task['percent'] = '100%'
                task['percent_num'] = 100
                task['filepath'] = d.get('filename', '')
    return hook


def run_download(task_id, url, fmt, proxy, cookies_from_browser='', cookie_file=''):
    ydl_opts = {
        # Always try to merge bestaudio with the requested format if it's video-only
        'format': fmt if '+' in fmt or '/' in fmt else f'{fmt}+bestaudio/{fmt}/bestvideo+bestaudio/best',
        'outtmpl': os.path.join(DOWNLOAD_DIR, '%(title)s.%(ext)s'),
        'progress_hooks': [make_progress_hook(task_id)],
        'merge_output_format': 'mp4',
        'quiet': True,
        'no_warnings': True,
        'noplaylist': True,
        # Subtitle settings
        'writesubtitles': True,
        'subtitleslangs': ['zh-Hans', 'zh-Hant', 'zh-CN', 'zh-TW', 'zh'],
        'embedsubtitles': True,
        'compat_opts': set(['no-live-chat']), # Prevent hanging on live chat
    }
    if proxy:
        ydl_opts['proxy'] = proxy
    if cookie_file and os.path.isfile(cookie_file):
        ydl_opts['cookiefile'] = cookie_file
    elif cookies_from_browser:
        ydl_opts['cookiesfrombrowser'] = (cookies_from_browser,)

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([url])
        with tasks_lock:
            if task_id in tasks:
                tasks[task_id]['status'] = 'done'
                tasks[task_id]['percent'] = '100%'
                tasks[task_id]['percent_num'] = 100
    except Exception as e:
        if "user_abort" in str(e):
            return
        with tasks_lock:
            if task_id in tasks:
                tasks[task_id]['status'] = 'error'
                tasks[task_id]['error'] = str(e)



@app.route('/')
def index():
    return render_template('index.html')


def find_browser_cookies(browser_name):
    """Finds the browser cookie SQLite file path on Windows."""
    local = os.environ.get('LOCALAPPDATA', '')
    if not local:
        return None
    
    paths = {
        'chrome': Path(local) / "Google/Chrome/User Data/Default/Network/Cookies",
        'edge': Path(local) / "Microsoft/Edge/User Data/Default/Network/Cookies",
    }
    
    path = paths.get(browser_name.lower())
    if path and path.exists():
        return str(path)
    
    # Try 'Profile 1', 'Profile 2' etc if 'Default' fails for Chrome
    if browser_name.lower() == 'chrome':
        for i in range(1, 10):
            p = Path(local) / f"Google/Chrome/User Data/Profile {i}/Network/Cookies"
            if p.exists():
                return str(p)
    return None


@app.route('/api/sync_browser', methods=['POST'])
def sync_browser():
    """Clones the browser's cookie database to a temp file to bypass locks."""
    data = request.json or {}
    browser = data.get('browser', 'chrome').lower()
    
    src = find_browser_cookies(browser)
    if not src:
        return jsonify({'error': f'未找到 {browser} 的 Cookie 文件。该浏览器可能未安装在默认路径。'}), 404
        
    try:
        # Create a temp file to store the cloned cookies
        tmp_fd, tmp_path = tempfile.mkstemp(suffix='_cookies.sqlite')
        os.close(tmp_fd)
        
        # Use our sqlite3-URI trick to clone the potentially locked file
        src_uri = f'file:{src}?immutable=1'
        with sqlite3.connect(src_uri, uri=True) as src_conn:
            with sqlite3.connect(tmp_path) as dst_conn:
                src_conn.backup(dst_conn)
        
        return jsonify({
            'ok': True,
            'path': tmp_path,
            'browser': browser
        })
    except Exception as e:
        return jsonify({'error': f'同步失败: {str(e)}'}), 500


@app.route('/api/info', methods=['POST'])
def get_info():
    data = request.json or {}
    url = (data.get('url') or '').strip()
    proxy = (data.get('proxy') or '').strip()
    cookies_from_browser = (data.get('cookies_from_browser') or '').strip()
    cookie_file = (data.get('cookie_file') or '').strip().strip('"').strip("'")
    if not url:
        return jsonify({'error': 'URL is required'}), 400

    ydl_opts = {
        'quiet': True,
        'no_warnings': True,
        'skip_download': True,
        'noplaylist': True,
    }
    if proxy:
        ydl_opts['proxy'] = proxy
        
    # Use cookie file (including synced ones) if provided, else fallback to browser name
    if cookie_file and os.path.isfile(cookie_file):
        ydl_opts['cookiefile'] = cookie_file
    elif cookies_from_browser:
        ydl_opts['cookiesfrombrowser'] = (cookies_from_browser,)

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)

        formats = []
        seen = set()
        for f in (info.get('formats') or []):
            ext = f.get('ext', '')
            vcodec = f.get('vcodec', 'none')
            acodec = f.get('acodec', 'none')
            height = f.get('height')
            tbr = f.get('tbr')

            # Only include video+audio merged or video-only formats for display
            if vcodec == 'none' and acodec == 'none':
                continue
            label = f.get('format_note') or f.get('format_id', '')
            if height:
                key = f"{height}p-{ext}"
            else:
                key = f.get('format_id', '')

            if key in seen:
                continue
            seen.add(key)

            size_bytes = f.get('filesize') or f.get('filesize_approx') or 0
            size_str = f"{size_bytes / 1024 / 1024:.1f} MB" if size_bytes else '未知'

            formats.append({
                'format_id': f['format_id'],
                'ext': ext,
                'resolution': f"{height}p" if height else label,
                'vcodec': vcodec,
                'acodec': acodec,
                'size': size_str,
                'tbr': round(tbr, 1) if tbr else None,
                'label': f"{height}p {ext} ({size_str})" if height else f"{label} {ext} ({size_str})",
            })

        # Sort by resolution descending
        formats.sort(key=lambda x: int(x['resolution'].replace('p', '')) if x['resolution'].endswith('p') and x['resolution'][:-1].isdigit() else 0, reverse=True)

        # Suggest best format
        best = next(
            (f for f in formats if f['resolution'].endswith('p') and f['vcodec'] != 'none' and f['acodec'] != 'none'),
            None
        )
        best_fmt = best['format_id'] if best else 'bestvideo+bestaudio/best'

        return jsonify({
            'title': info.get('title', '未知标题'),
            'thumbnail': info.get('thumbnail', ''),
            'uploader': info.get('uploader', ''),
            'duration': info.get('duration_string', ''),
            'view_count': info.get('view_count', 0),
            'platform': info.get('extractor_key', ''),
            'formats': formats,
            'best_format': best_fmt,
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/download', methods=['POST'])
def start_download():
    data = request.json or {}
    url = (data.get('url') or '').strip()
    fmt = (data.get('format_id') or 'bestvideo+bestaudio/best').strip()
    proxy = (data.get('proxy') or '').strip()
    cookies_from_browser = (data.get('cookies_from_browser') or '').strip()
    cookie_file = (data.get('cookie_file') or '').strip().strip('"').strip("'")
    title = (data.get('title') or url).strip()
    thumbnail = (data.get('thumbnail') or '').strip()

    if not url:
        return jsonify({'error': 'URL is required'}), 400

    task_id = str(uuid.uuid4())
    with tasks_lock:
        tasks[task_id] = {
            'id': task_id,
            'url': url,
            'title': title,
            'thumbnail': thumbnail,
            'format_id': fmt,
            'status': 'pending',
            'percent': '0%',
            'percent_num': 0,
            'speed': '',
            'eta': '',
            'downloaded': '',
            'total': '',
            'error': '',
            'filepath': '',
        }

    t = threading.Thread(target=run_download, args=(task_id, url, fmt, proxy, cookies_from_browser, cookie_file), daemon=True)
    t.start()

    return jsonify({'task_id': task_id})


@app.route('/api/tasks', methods=['GET'])
def list_tasks():
    with tasks_lock:
        return jsonify(list(tasks.values()))


@app.route('/api/status/<task_id>', methods=['GET'])
def task_status(task_id):
    with tasks_lock:
        task = tasks.get(task_id)
    if not task:
        return jsonify({'error': 'Task not found'}), 404
    return jsonify(task)


@app.route('/api/tasks/<task_id>', methods=['DELETE'])
def delete_task(task_id):
    with tasks_lock:
        tasks.pop(task_id, None)
    return jsonify({'ok': True})


@app.route('/api/open_folder', methods=['GET'])
def open_folder():
    import subprocess
    subprocess.Popen(['explorer', DOWNLOAD_DIR])
    return jsonify({'ok': True, 'path': DOWNLOAD_DIR})


# Persistent cookies dir
COOKIES_DIR = str(Path.home() / 'Downloads' / '视频下载器')
os.makedirs(COOKIES_DIR, exist_ok=True)


@app.route('/api/upload_cookies', methods=['POST'])
def upload_cookies():
    if 'file' not in request.files:
        return jsonify({'error': '没有文件'}), 400
    f = request.files['file']
    dest = os.path.join(COOKIES_DIR, 'cookies.txt')
    f.save(dest)
    return jsonify({'ok': True, 'path': dest})


@app.after_request
def add_header(response):
    response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, post-check=0, pre-check=0, max-age=0'
    response.headers['Pragma'] = 'no-cache'
    response.headers['Expires'] = '-1'
    return response


if __name__ == '__main__':
    import webbrowser
    print(f"\n✅ 视频下载器已启动！")
    print(f"📁 下载目录: {DOWNLOAD_DIR}")
    print(f"🌐 浏览器地址: http://localhost:5000\n")
    webbrowser.open('http://localhost:5000')
    app.run(debug=False, host='0.0.0.0', port=5000)
