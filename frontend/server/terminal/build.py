"""Run one fixed build in a disposable workspace. Reserve stdout for downloads."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile


def run(*args, cwd=None):
    print('+', *args, file=sys.stderr, flush=True)
    subprocess.run(args, cwd=cwd, check=True, stdout=sys.stderr, stdin=subprocess.DEVNULL)


def node_install():
    if not Path('package.json').is_file():
        raise ValueError('Select package.json in the project directory.')
    locked = Path('package-lock.json').is_file() or Path('npm-shrinkwrap.json').is_file()
    run('npm', 'ci' if locked else 'install', '--include=dev', '--ignore-scripts',
        '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/')


def python_install(pytest=False):
    if not Path('requirements.txt').is_file():
        raise ValueError('Select requirements.txt in the project directory.')
    # Only allow named wheel requirements. pip options, local projects and
    # direct URLs could override the binary-only policy or invoke build hooks.
    for line in Path('requirements.txt').read_text(encoding='utf-8-sig').splitlines():
        requirement = line.partition('#')[0].strip()
        if requirement and not re.fullmatch(r"""[A-Za-z0-9][A-Za-z0-9_.\[\],~=!<>*+; '()\t"-]*""", requirement):
            raise ValueError('Use named PyPI packages and version constraints in requirements.txt.')
    run('python3', '-I', '-m', 'venv', '/tmp/rev9-venv')
    os.environ['PATH'] = '/tmp/rev9-venv/bin:' + os.environ['PATH']
    run('python3', '-I', '-m', 'pip', 'install', '--disable-pip-version-check',
        '--no-cache-dir', '--only-binary=:all:', '-r', 'requirements.txt',
        *(['pytest'] if pytest else []))


def artifact(path, limit):
    if not path.is_file() or path.is_symlink() or not 0 < path.stat().st_size <= limit:
        raise ValueError('Expected a nonempty build output within the download limit.')
    with path.open('rb') as source:
        shutil.copyfileobj(source, sys.stdout.buffer)


def android():
    root = Path('android') if Path('android').is_dir() else Path('.')
    if Path('package.json').is_file():
        node_install()
        if root == Path('.') and Path('node_modules/.bin/expo').is_file():
            # Resolve the matching bare template through npm, without global npx installs.
            major = int(json.loads(Path('node_modules/expo/package.json').read_text())['version'].split('.')[0])
            run('npm', 'pack', '--ignore-scripts', '--pack-destination=/tmp', f'expo-template-bare-minimum@sdk-{major}')
            template, = Path('/tmp').glob('expo-template-bare-minimum-*.tgz')
            run('node_modules/.bin/expo', 'prebuild', '--platform', 'android', '--no-install',
                '--template', str(template))
            root = Path('android')
            run('npm', 'install', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund')
    if not any((root / name).is_file() for name in ('settings.gradle', 'settings.gradle.kts')):
        raise ValueError('Select the Android Gradle project or an Expo package.json and app config.')
    # A preinstalled Gradle distribution avoids executing a project-supplied wrapper.
    run('gradle', '--no-daemon', '--max-workers=2', '-Dorg.gradle.jvmargs=-Xmx2048m',
        '-Dhttps.proxyHost=127.0.0.1', '-Dhttps.proxyPort=8181', ':app:assembleDebug', cwd=root)
    outputs = list((root / 'app/build/outputs/apk/debug').glob('*.apk'))
    if len(outputs) != 1:
        raise ValueError('Expected one debug APK in app/build/outputs/apk/debug.')
    apk = outputs[0]
    with zipfile.ZipFile(apk) as package:
        if 'AndroidManifest.xml' not in package.namelist() or 'classes.dex' not in package.namelist():
            raise ValueError('Missing Android manifest or compiled application code.')
    run('/opt/android-sdk-linux/build-tools/36.0.0/apksigner', 'verify', str(apk))
    artifact(apk, 128 * 1024 * 1024)


def main(kind, directory, install, *command):
    os.chdir(directory)
    if install == 'yes':
        proxy = 'http://127.0.0.1:8181'
        os.environ.update(HTTPS_PROXY=proxy, https_proxy=proxy, npm_config_https_proxy=proxy,
                          npm_config_fetch_retries='1', npm_config_maxsockets='8',
                          EXPO_NO_TELEMETRY='1', EXPO_NO_GIT_STATUS='1')
        if kind == 'apk':
            android()
            return
        if kind == 'install':
            if Path('requirements.txt').is_file():
                python_install()
            if Path('package.json').is_file():
                node_install()
                lock = Path('package-lock.json')
                if lock.is_file():
                    artifact(lock, 2_000_000)
            elif not Path('requirements.txt').is_file():
                raise ValueError('Select package.json or requirements.txt.')
            return
        if kind in ('python', 'pytest'):
            python_install(pytest=kind == 'pytest')
        else:
            node_install()
        # Revoke the socket at the broker before running project commands.
        import socket
        with socket.socket(socket.AF_UNIX) as control:
            control.connect('/run/rev9-registry.sock')
            control.sendall(b'POST /finish HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n')
            if not control.recv(1024).startswith(b'HTTP/1.1 204'):
                raise ValueError('Could not close the package proxy.')
        for key in ('HTTPS_PROXY', 'https_proxy', 'npm_config_https_proxy'):
            os.environ.pop(key, None)
    os.environ['npm_config_offline'] = 'true'
    if kind == 'typescript':
        os.environ['PATH'] = str(Path.cwd() / 'node_modules/.bin') + ':' + os.environ['PATH']
    run(*command)


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode or 1)
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        sys.exit(str(error))
