"""Manage the RiffRoom library via the authenticated API. No stored credentials."""
import argparse
import getpass
import hashlib
import http.cookiejar
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
import warnings
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = 'https://bandable.example.com'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def client(base):
    session = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def post(action, data, raw=None):
        headers = {'Origin': ORIGIN, 'X-Riffroom': '1', 'Content-Type': 'application/json'}
        body = json.dumps(data, ensure_ascii=False).encode()
        if raw is not None:
            headers['X-Score'] = urllib.parse.quote_from_bytes(body, safe='')
            headers['Content-Type'] = 'application/octet-stream'
            body = raw
        req = urllib.request.Request(base + '/api/v1/hub/' + action, data=body, headers=headers)
        try:
            with session.open(req, timeout=120) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            try:
                detail = json.load(exc).get('error')
            except (ValueError, AttributeError):
                detail = None
            raise RuntimeError(f'{action} HTTP {exc.code}  {detail or "请求失败"}') from None

    return post


def import_pack(post, path, apply):
    raw = path.read_bytes()
    result = post('catalog-import', {'preview': True, 'publish': False}, raw)
    print(f'预览  新增草稿 {result["added"]}  跳过重复 {result["skipped"]}')
    if not apply or not result['added']:
        return
    saved = post('catalog-import', {'preview': False, 'publish': False}, raw)
    print(f'入库  新增 {saved["added"]}  跳过 {saved["skipped"]}  上架 {saved["published"]}')
    check = post('catalog-import', {'preview': True, 'publish': False}, raw)
    if check['added'] or saved['published']:
        raise RuntimeError('入库结果与预期不一致，请检查曲库')


def clean_tests(post, me, apply):
    ids = ['coast', 'train', 'sunset', 'tide', 'pine']
    seed = ROOT / 'seed'
    originals = {r['id']: r for r in json.loads((seed / 'examples.json').read_text('utf8'))}

    def lookup():
        return post('catalog-admin', {'ids': ids, 'limit': 5})

    page = lookup()
    if not page['total']:
        print('五份示例谱均已移除')
        return
    refs = []
    for r in page['items']:
        if r['id'] not in ids or r['active'] or r.get('state') != 'trash':
            raise RuntimeError('请先将指定测试谱移入回收站，或检查非目标条目，已停止')
        original = originals[r['id']]
        backup = seed / (original['id'] + '.' + original['ext'])
        if (any(r[k] != original[k] for k in ('sha', 'title', 'author', 'source', 'ext'))
                or hashlib.sha256(backup.read_bytes()).hexdigest() != r['sha']):
            raise RuntimeError('原谱或备份不一致，已停止')
        print(r['id'], r['title'], '回收站中，原件校验通过')
        refs.append({k: r[k] for k in ('id', 'sha', 'revision')})
    if len(refs) != page['total'] or not page.get('canDelete'):
        raise RuntimeError('请核对曲目数量、后端版本和超级管理员权限')
    payload = {'items': refs, 'account': me['id']}
    check = post('catalog-delete', dict(payload, preview=True))
    if check['blocked']:
        for item in check['blocked']:
            print(item['title'], '、'.join(item['reasons']))
        raise RuntimeError('存在引用，整批未删除')
    print(f'预检通过  {len(refs)} 份')
    if any(check.get('impact', {}).values()):
        raise RuntimeError('仍有收藏或歌单关联，请在后台查看影响范围')
    if apply and input('输入 DELETE 确认永久删除上述测试谱，其他输入取消  ') == 'DELETE':
        saved = post('catalog-delete', dict(payload, preview=False, confirmed=True))
        if saved['changed'] != len(refs) or lookup()['total']:
            raise RuntimeError('请复核删除结果')
        print(f'已删除 {saved["changed"]} 份，待回收原件 {saved["reclaimed"]} 份')


def credits(post, me, args):
    result = post('catalog-admin', {'id': args.score} if args.score else {'q': args.find, 'limit': 100})
    for row in result['items']:
        work = row['work']
        print(row['id'], row['title'], row['author'], row.get('state'), row.get('version', ''), row['source'])
        print('原作', work['artist'], '作曲', work.get('composer', ''), '作词', work.get('lyricist', ''), '原曲编曲', work.get('arranger', ''),
              '改编', row.get('arranger', ''), '制谱', row.get('transcriber', ''), '共享版本', work['versions'])
    if not args.score:
        print('匹配', result['total'], '份，最多显示 100 份')
        return
    if result['total'] != 1:
        raise RuntimeError('曲谱 ID 不存在')
    patch = {k: v for k, v in vars(args).items() if k in (
        'artist', 'composer', 'lyricist', 'originalArranger', 'arranger', 'transcriber', 'version') and v is not None}
    if not patch:
        return
    print('将更新', patch)
    if not args.apply:
        return
    payload = dict(account=me['id'], id=row['id'], sha=row['sha'], revision=row['revision'],
                   workId=work['id'], workRevision=work['revision'], sharedVersions=args.shared_versions,
                   patch=patch, confirmed=True)
    saved = post('catalog-credits', payload)
    for k, v in patch.items():
        actual = saved.get(k) if k in ('arranger', 'transcriber', 'version') else saved['work'].get('arranger' if k == 'originalArranger' else k)
        if actual != v.strip():
            raise RuntimeError('请核对已保存的字段 ' + k)
    print('已写入并回读核对', saved['title'], '修订号', saved['revision'])


def main():
    parser = argparse.ArgumentParser(description='乐队有谱曲库工具，默认仅预览')
    task = parser.add_mutually_exclusive_group(required=True)
    task.add_argument('--pack', type=Path, help='导入 .riffpack 为草稿')
    task.add_argument('--clean-tests', action='store_true', help='预检回收站中的五份示例谱，需超级管理员')
    task.add_argument('--find', help='搜索曲谱并显示 ID 和署名')
    task.add_argument('--score', help='指定单份曲谱 ID 查看或补齐署名')
    for name in ('artist', 'composer', 'lyricist', 'arranger', 'transcriber', 'version'):
        parser.add_argument('--' + name)
    parser.add_argument('--original-arranger', dest='originalArranger')
    parser.add_argument('--shared-versions', type=int, help='确认会影响的共享歌曲版本数')
    parser.add_argument('--apply', action='store_true', help='预览后执行')
    parser.add_argument('--public', action='store_true', help='使用公网 API，默认局域网')
    args = parser.parse_args()
    if args.pack and (not args.pack.is_file() or args.pack.suffix.lower() != '.riffpack'
                      or not 0 < args.pack.stat().st_size <= 17 * 1024 * 1024):
        parser.error('请选择 17 MiB 内的 .riffpack 文件')
    base = 'https://bandable-' + ('api' if args.public else 'lan') + '.example.com:16666'
    print(base, '执行' if args.apply else '仅预览')
    post = client(base)
    warnings.simplefilter('error', getpass.GetPassWarning)
    post('login', {'name': input('管理员用户名  ').strip(), 'password': getpass.getpass('密码  ')})
    try:
        me = post('home', {})['me']
        if not me or not me.get('admin'):
            raise RuntimeError('需管理员账号')
        if args.find is not None or args.score is not None:
            credits(post, me, args)
        elif args.pack:
            import_pack(post, args.pack, args.apply)
        else:
            clean_tests(post, me, args.apply)
    finally:
        try:
            post('logout', {})
        except (OSError, ValueError, RuntimeError):
            print('退出请求未成功，本次会话可能仍有效', file=sys.stderr)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, EOFError, getpass.GetPassWarning) as error:
        sys.exit(str(error))
