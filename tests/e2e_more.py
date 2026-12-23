"""E2E-тест 2: остальные кнопки и экспорт. Запуск: python3 tests/e2e.py <папка с clip.webm, music.wav, photo.png>"""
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

    num = lambda label, v: (pg.locator(f'#sheetBody input[type=number][aria-label="{label}"]').fill(str(v)), pg.locator(f'#sheetBody input[type=number][aria-label="{label}"]').press('Enter'), wait(150))
    add_file('Видео', 'clip.webm')
    # пипетка
    tab('fx'); sb('+ Chroma Key'); pg.locator('#sheetBody input[type=color]').fill('#0000ff'); wait()
    check('wrong key keeps green', px(.5,.05)[1] > 180)
    sb('Пипетка'); bb = pg.locator('#overlay').bounding_box(); pg.mouse.click(bb['x']+bb['width']*.5, bb['y']+bb['height']*.05)
    check('pipette picks and keys', max(px(.5,.05)) < 40 and px()[0] > 180, L()[0]['effects'][0]['color'])
    sb('+ Curves'); pg.locator('#sheetBody .card').nth(1).locator('button', has_text='↑').click()
    check('effect reorder', [e['type'] for e in L()[0]['effects']] == ['curves','chromakey'])
    card = pg.locator('#sheetBody .card').first
    card.locator('button', has_text='R').filter(has_text='R').nth(1).click(); wait()
    cv = pg.locator('#sheetBody canvas.graph'); cv.scroll_into_view_if_needed(); bb = cv.bounding_box()
    pg.mouse.click(bb['x']+bb['width']*.5, bb['y']+bb['height']*.2); wait()
    curves = lambda: L()[0]['effects'][0]['curves']
    check('red curve point', len(curves()['r']) == 3, curves()['r'])
    sb('Удалить точку'); check('remove curve point', len(curves()['r']) == 2)
    pg.mouse.click(bb['x']+bb['width']*.5, bb['y']+bb['height']*.2); sb('Сброс'); check('reset curve', len(curves()['r']) == 2)
    pg.locator('#sheetBody .card input[type=checkbox]').last.uncheck(); check('disable effect', px(.5,.05)[1] > 180)
    for _ in range(2): pg.locator('[aria-label="Удалить эффект"]').first.click()
    # pen: редактирование точек
    tab('mask'); sb('Pen Tool'); wait(); bb = pg.locator('#overlay').bounding_box()
    for x,y in [(.2,.2),(.8,.2),(.8,.8),(.2,.8)]: pg.mouse.click(bb['x']+bb['width']*x, bb['y']+bb['height']*y); wait(100)
    sb('Убрать последнюю точку'); check('remove last point', len(L()[0]['masks'][0]['points']) == 3)
    sb('Готово'); sb('Редактировать точки'); pg.mouse.move(bb['x']+bb['width']*.8, bb['y']+bb['height']*.8); pg.mouse.down(); pg.mouse.move(bb['x']+bb['width']*.6, bb['y']+bb['height']*.9, steps=4); pg.mouse.up(); wait()
    pts = L()[0]['masks'][0]['points']; check('drag mask point', len(pts) == 3 and pts[2]['x'] < 200, pts[2])
    sb('Готово'); pg.locator('[aria-label="Удалить маску"]').click()
    # speed ramp
    tab('props'); ev('__nge.seek(0)'); pg.locator('[aria-label="Keyframe: Скорость ×"]').click()
    ev('__nge.seek(2)'); wait(); num('Скорость ×', 3)
    d = L()[0]['duration']; check('speed ramp limits to source', 2 < d < 3, d)
    pg.click('#btnUndo'); pg.click('#btnUndo')
    # кнопки слоя
    tab('layer'); ev('__nge.seek(1)'); sb('Обрезать начало'); check('trim start button', abs(L()[0]['start']-1) < .05 and abs(L()[0]['inPoint']-1) < .05)
    ev('__nge.seek(3)'); sb('Обрезать конец'); check('trim end button', abs(L()[0]['duration']-2) < .05)
    num_start = pg.locator('#sheetBody label', has_text='Начало, с').locator('input'); num_start.fill('0'); num_start.press('Enter'); wait()
    check('start field', L()[0]['start'] == 0)
    pg.click('#btnDup'); tab('layer'); sb('Встык к предыдущему'); wait(); check('butt join', abs(L()[1]['start']-0) < .05 or abs(L()[1]['start']-2) < .05, L()[1]['start'])
    ls = pg.locator('#sheetBody label', has_text='Начало, с').locator('input'); ls.fill('3'); ls.press('Enter'); wait(); sb('Встык к предыдущему'); wait()
    check('butt to previous end', abs(L()[1]['start']-2) < .05, L()[1]['start'])
    sb('Слой ниже'); sb('Слой выше'); check('layer up/down', L()[1]['start'] > 1)
    pg.click('#btnDel')
    pg.locator('.label [aria-label="Звук"]').first.click(); check('mute', L()[0]['muted']); pg.locator('.label [aria-label="Звук"]').first.click()
    # свой шрифт
    tab('add'); sb('T Текст'); tab('props'); before = ev("document.querySelector('#preview').toDataURL()")
    with pg.expect_file_chooser() as fc: sb('Загрузить шрифт')
    fc.value.set_files(str(fx/'font.ttf')); wait(1500)
    check('custom font', L()[1]['text']['font'].startswith('f_') and ev("document.querySelector('#preview').toDataURL()") != before)
    pg.fill('#sheetBody textarea', 'NEXT GEN'); pg.locator('#sheetBody textarea').blur(); wait()
    tab('fx'); sb('+ Glow'); tab('anim'); sb('Выезд снизу'); ev('__nge.seek(1.5)'); wait(600)
    pg.screenshot(path=str(fx/'text.png'))
    pg.keyboard.press('Space'); wait(600); pg.keyboard.press('Space'); check('space plays', ev('__nge.time') > 1.6)
    # настройки проекта
    pg.click('#btnProject'); wait(500); pg.locator('#sheetBody select[aria-label="Формат кадра"]').select_option('1920x1080'); wait(500)
    check('aspect 16:9', P()['width'] == 1920); pg.click('#btnUndo'); wait(500); check('undo aspect', P()['width'] == 1080)
    pg.click('#btnProject'); wait(500)
    for label, val in [('FPS проекта','60'),('Качество превью','360')]: pg.locator(f'#sheetBody select[aria-label="{label}"]').select_option(val); wait(400)
    check('project fps', P()['fps'] == 60)
    # экспорт: отмена, затем 4K60
    pg.click('#btnExport'); q = pg.locator('#sheetBody select').nth(0); f = pg.locator('#sheetBody select').nth(1)
    q.select_option('1080'); f.select_option('30'); pg.click('#btnRender'); wait(700); sb('Отмена'); wait(1500)
    check('cancel export', 'отмен' in pg.inner_text('#exportInfo'), pg.inner_text('#exportInfo'))
    pg.click('#sheetClose'); pg.click('.label span >> text=clip.webm'); tab('layer')
    for label in ['Длина, с']:
        n = pg.locator('#sheetBody label', has_text=label).locator('input'); n.fill('1'); n.press('Enter'); wait()
    pg.click('.label span >> text=Текст'); n = pg.locator('#sheetBody label', has_text='Длина, с').locator('input'); n.fill('1'); n.press('Enter'); wait()
    for quality, fps, name in [('2160','60','4k.mp4'), ('1440','24','1440.mp4'), ('1080','30','1080.mp4')]:
        pg.click('#btnExport'); q.select_option(quality); f.select_option(fps)
        with pg.expect_download(timeout=600000) as dl: pg.click('#btnRender')
        dl.value.save_as(str(fx/name)); wait(800); info = pg.inner_text('#exportInfo'); check(f'export {quality}p{fps}', 'Готово' in info, info)
    with pg.expect_download() as dl: sb('Сохранить ещё раз')
    check('save again', True)
    b.close()
srv.shutdown()
check('no console errors', not errors, errors[:5])
print('FAILED:' if failed else 'ALL PASSED', failed if failed else '')
