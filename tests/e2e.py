"""E2E-тест в Chromium. Запуск: python3 tests/e2e.py <папка с clip.webm, music.wav, photo.png>"""
import sys, json, threading, functools, http.server, pathlib
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent / 'www'
fx = pathlib.Path(sys.argv[1]).resolve()
class Q(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.js': 'text/javascript'}
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Q, directory=str(root)))
threading.Thread(target=srv.serve_forever, daemon=True).start()

failed, errors = [], []
def check(name, ok, extra=''):
    print(('PASS ' if ok else 'FAIL ') + name, extra)
    if not ok: failed.append(name)

with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 390, 'height': 844}, has_touch=True, accept_downloads=True)
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: m.type == 'error' and errors.append(m.text))
    pg.on('dialog', lambda d: d.accept())
    def until(expr, timeout=20000):  # без eval на странице: CSP остаётся включённой
        for _ in range(timeout // 100):
            if pg.evaluate(expr): return
            pg.wait_for_timeout(100)
        raise TimeoutError(expr)
    pg.goto(f'http://127.0.0.1:{srv.server_port}/index.html')
    until('!!window.__nge')
    ev = pg.evaluate
    wait = lambda ms=250: pg.wait_for_timeout(ms)
    P = lambda: ev('__nge.project')
    L = lambda: P()['layers']
    tab = lambda t: (pg.click(f'#tabs [data-tab={t}]') if not ev(f"document.querySelector('#tabs [data-tab={t}]').classList.contains('on')") else None)
    sb = lambda text: pg.locator('#sheetBody button', has_text=text).first.click()
    def px(x=.5, y=.5):  # цвет пикселя превью
        wait(400)
        return ev(f"(()=>{{const e=__nge.engine,g=e.gl,a=new Uint8Array(4);g.bindFramebuffer(g.FRAMEBUFFER,null);g.readPixels(Math.floor({x}*e.w),Math.floor((1-{y})*e.h),1,1,g.RGBA,g.UNSIGNED_BYTE,a);return [...a].slice(0,3)}})()")
    def add_file(label, name):
        tab('add')
        with pg.expect_file_chooser() as fc: sb(label)
        n = len(L()); fc.value.set_files(str(fx / name))
        until(f'__nge.project.layers.length > {n}'); wait(500)

    add_file('Видео', 'clip.webm')
    v = L()[0]
    check('import video', v['type'] == 'video' and abs(v['duration'] - 4) < .2, v['duration'])
    check('video frame rendered', px()[0] > 180 and px(.5, .05)[1] > 180, (px(), px(.5, .05)))

    # chroma key
    tab('fx'); sb('+ Chroma Key'); c = px(.5, .05)
    check('chroma key removes green', max(c) < 40, c)
    check('chroma key keeps red', px()[0] > 180, px())
    pg.click('#btnUndo'); check('undo', px(.5, .05)[1] > 180)
    pg.click('#btnRedo'); check('redo', max(px(.5, .05)) < 40)
    pg.locator('[aria-label="Удалить эффект"]').click()

    for name in ['Blur', 'Glow', 'RGB Split', 'Chromatic Aberration', 'Color Correction', 'Curves']:
        tab('fx')
        before = ev("document.querySelector('#preview').toDataURL()")
        pg.locator('#sheetBody .grid button', has_text='+ ' + name).first.click()
        if name == 'Color Correction':
            n = pg.locator('#sheetBody input[type=number][aria-label="Насыщенность"]'); n.fill('0'); n.press('Enter')
        if name == 'Curves':
            cv = pg.locator('#sheetBody canvas.graph'); cv.scroll_into_view_if_needed(); bb = cv.bounding_box()
            pg.mouse.click(bb['x'] + bb['width'] * .5, bb['y'] + bb['height'] * .15)
        wait(500)
        after = ev("document.querySelector('#preview').toDataURL()")
        check(f'effect {name} changes picture', before != after and len(L()[0]['effects']) == 1)
        pg.locator('[aria-label="Удалить эффект"]').click(); wait()

    # маски
    tab('mask'); sb('+ Эллипс'); check('ellipse mask', max(px(.05, .05)) < 40 and px()[0] > 180)
    pg.locator('#sheetBody label', has_text='Инвертировать').locator('input').check()
    check('invert mask', max(px()) < 40 and px(.05, .05)[1] > 180)
    pg.locator('[aria-label="Удалить маску"]').click()
    sb('Pen Tool'); wait(300); bb = pg.locator('#overlay').bounding_box()
    for x, y in [(.2, .2), (.8, .2), (.5, .8)]:
        pg.mouse.click(bb['x'] + bb['width'] * x, bb['y'] + bb['height'] * y); wait(150)
    m = L()[0]['masks'][0]
    check('pen tool 3 points', len(m['points']) == 3, m['points'])
    check('pen mask clips', max(px(.05, .9)) < 40 and px()[0] > 180, (px(.05,.9), px()))
    pg.locator('#sheetBody label', has_text='Bezier').locator('input').check(); check('bezier mask renders', px()[0] > 180)
    pg.locator('[aria-label="Удалить маску"]').click()

    # keyframes + график
    tab('props'); ev('__nge.seek(0)'); pg.locator('[aria-label="Keyframe: X"]').click()
    ev('__nge.seek(2)'); wait(); n = pg.locator('#sheetBody input[type=number][aria-label="X"]'); n.fill('400'); n.press('Enter')
    k = L()[0]['props']['x']['k']
    check('keyframes created', len(k) == 2 and k[1]['v'] == 400, k)
    ev('__nge.seek(1)'); wait()
    check('linear interpolation', abs(float(n.input_value()) - 200) < 3, n.input_value())
    pg.locator('[aria-label="График: X"]').click(); sb('Ease In'); wait()
    pg.locator('[aria-label="Keyframe: X"]').wait_for()
    check('bezier preset', L()[0]['props']['x']['k'][0]['e'] == [0.42, 0, 1, 1])
    cv = pg.locator('#sheetBody canvas.graph').first; bb = cv.bounding_box()
    pg.mouse.move(bb['x'] + bb['width'] * .45, bb['y'] + bb['height'] * .77); pg.mouse.down(); pg.mouse.move(bb['x'] + bb['width'] * .7, bb['y'] + bb['height'] * .5, steps=4); pg.mouse.up()
    check('drag bezier handle', L()[0]['props']['x']['k'][0]['e'] != [0.42, 0, 1, 1])
    for name in ['Ease Out', 'Ease In-Out', 'Overshoot', 'Hold', 'Linear']: sb(name)
    tab('anim'); sb('Удалить все keyframes')
    n_keys = lambda: sum(len(q['k']) for q in L()[0]['props'].values())
    check('remove keyframes', n_keys() == 0)
    for name in ['Появление', 'Исчезание', 'Выезд снизу', 'Выезд справа', 'Pop', 'Медленный зум', 'Вращение']: sb(name)
    check('presets make keyframes', n_keys() >= 8, n_keys())
    ev('__nge.seek(0)'); sb('Keyframe ▶'); check('next keyframe', ev('__nge.time') > 0)
    sb('◀ Keyframe'); check('prev keyframe', ev('__nge.time') == 0)
    sb('Удалить все keyframes')
    # speed ramp
    tab('props'); n = pg.locator('#sheetBody input[type=number][aria-label="Скорость ×"]'); n.fill('2'); n.press('Enter')
    check('speed shortens clip to source', abs(L()[0]['duration'] - 2) < .1, L()[0]['duration'])
    pg.click('#btnUndo')

    # нарезка / склейка / дубль / удаление
    pg.click('#sheetClose'); ev('__nge.seek(1.5)'); pg.click('#btnSplit'); l = L()
    check('split', len(l) == 2 and abs(l[1]['inPoint'] - 1.5) < .01, [(q['start'], q['duration']) for q in l])
    pg.locator('.label span').nth(1).click(); tab('layer'); sb('Склеить части')
    check('join', len(L()) == 1 and abs(L()[0]['duration'] - 4) < .1)
    pg.click('#btnDup'); check('duplicate', len(L()) == 2)
    pg.click('#btnDel'); check('delete', len(L()) == 1)
    pg.click('#sheetClose')

    # timeline drag и trim
    pg.click('#btnZoomOut'); pg.locator('.clip').first.click(); wait()
    def drag(sel, dx):
        bb = pg.locator(sel).first.bounding_box(); x, y = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + dx, y, steps=6); pg.mouse.up(); wait()
    drag('.clip.sel span + *, .clip.sel', 40)
    check('move clip', L()[0]['start'] > .5, L()[0]['start'])
    d0 = L()[0]['duration']; drag('.clip.sel .handle.r', -30); check('trim end', L()[0]['duration'] < d0 - .3, L()[0]['duration'])
    s0 = L()[0]['start']; drag('.clip.sel .handle.l', 30); check('trim start', L()[0]['start'] > s0 + .3 and L()[0]['inPoint'] > .3)
    pg.click('#btnZoomIn'); pg.click('#btnStart'); check('to start', ev('__nge.time') == 0)

    # остальные слои
    add_file('Фото', 'photo.png'); add_file('Аудио', 'music.wav')
    for label in ['T Текст', 'Прямоугольник', 'Эллипс', 'Звезда', 'Треугольник', 'Null-объект', 'Корр. слой']:
        tab('add'); sb(label); wait(100)
    types = [q['type'] for q in L()]
    check('all layer types', len(types) == 10, types)
    wait(800)
    check('waveforms drawn', pg.locator('.clip canvas').count() >= 2, pg.locator('.clip canvas').count())
    tab('fx'); sb('+ Color Correction'); n = pg.locator('#sheetBody input[type=number][aria-label="Экспозиция"]'); n.fill('-2'); n.press('Enter')
    check('adjustment layer affects below', max(px()) < 90, px()); pg.click('#btnDel')

    pg.locator('.label span', has_text='Текст').first.click(); tab('props')
    pg.fill('#sheetBody textarea', 'NEXT\nGEN'); pg.locator('#sheetBody textarea').blur()
    check('text edit', [q for q in L() if q['type'] == 'text'][0]['text']['content'] == 'NEXT\nGEN')
    tab('anim'); sb('Печатная машинка')
    tab('props'); pg.locator('#sheetBody label', has_text='Motion Blur').locator('input').check()
    pg.locator('#sheetBody select[aria-label="Смешивание"]').select_option('screen'); wait()

    # родители и группа
    tab('layer'); rect_id = [q for q in L() if q['name'] == 'Прямоугольник'][0]['id']
    pg.locator('#sheetBody select[aria-label="Родитель"]').select_option(rect_id); wait()
    check('parenting', [q for q in L() if q['type'] == 'text'][0]['parent'] == rect_id)
    pg.locator('#sheetBody .card label', has_text='Эллипс').locator('input').check(); sb('Сгруппировать')
    g = L()[-1]; check('group', g['name'] == 'Группа' and sum(q['parent'] == g['id'] for q in L()) == 2)
    sb('Разгруппировать'); check('ungroup', sum(q['parent'] == g['id'] for q in L()) == 0)
    pg.click('#btnDel')
    pg.locator('.label span', has_text='Звезда').click(); tab('layer'); i = [q['name'] for q in L()].index('Звезда')
    sb('Слой ниже'); check('reorder', [q['name'] for q in L()].index('Звезда') == i - 1)
    pg.locator('.label [aria-label="Видимость"]').first.click(); check('hide toggle', sum(q['hidden'] for q in L()) == 1)
    pg.locator('.label [aria-label="Видимость"]').first.click()

    # жест перемещения на превью
    pg.click('#sheetClose'); pg.locator('.label span', has_text='Треугольник').click(); wait()
    tri = lambda: [q for q in L() if q['name'] == 'Треугольник'][0]['props']['x']['v']
    bb = pg.locator('#overlay').bounding_box(); cx, cy = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 40, cy, steps=5); pg.mouse.up()
    check('drag on preview', tri() > 100, tri())

    # воспроизведение
    pg.click('#btnStart'); pg.click('#btnPlay'); wait(1500); t = ev('__nge.time'); pg.click('#btnPlay')
    check('playback advances', .5 < t < 2.5, t)
    pg.screenshot(path=str(fx / 'editor.png'))
    tab('fx'); pg.screenshot(path=str(fx / 'fx.png'))

    # сохранение
    wait(1200); n = len(L()); pid = P()['id']
    pg.reload(); until('!!window.__nge'); wait(1500)
    check('autosave + reload', P()['id'] == pid and len(L()) == n, len(L()))

    # проекты
    pg.click('#btnProject'); wait(400); sb('+ Новый проект'); wait(800)
    check('new project', len(L()) == 0 and P()['id'] != pid)
    pg.locator('#sheetBody button', has_text='Новый проект ·').first.click(); wait(1200)
    check('open project', P()['id'] == pid and len(L()) == n)
    pg.click('#btnProject'); wait(400); pg.locator('[aria-label="Удалить проект"]').first.click(); wait(600)
    check('delete other project', pg.locator('[aria-label="Удалить проект"]').count() == 0)

    # экспорт
    pg.click('#btnExport'); pg.locator('#sheetBody select').nth(0).select_option('720'); pg.locator('#sheetBody select').nth(1).select_option('24')
    with pg.expect_download(timeout=600000) as d: pg.click('#btnRender')
    d.value.save_as(str(fx / 'out.mp4'))
    wait(500); print('     ', pg.inner_text('#exportInfo'))
    check('export finished', 'Готово' in pg.inner_text('#exportInfo'))
    b.close()
srv.shutdown()
check('no console errors', not errors, errors[:5])
print('FAILED:' if failed else 'ALL PASSED', failed if failed else '')
