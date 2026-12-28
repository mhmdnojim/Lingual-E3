"""The audio and video of a book (web/tracks.py, web/library.py): each recording's number from its
name ("AEF3e_Level_3_SB_1.26.mp3": 1.26); a play button on every page where that number is printed
(over its ⊙, which OCR reads as 0: "01.26"); the ones on no page told; all taken out again, the
buttons of an old app imported kept.

Run: python -m unittest web/tests/test_tracks.py
"""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB / 'tools'))
sys.path.insert(0, str(WEB))
import db  # noqa: E402
import library  # noqa: E402
import tracks  # noqa: E402


def page(*lines):
    """A page's text document: its lines, each word 40 wide, 30 tall."""
    words = []
    for n, ln in enumerate(lines):
        for k, t in enumerate(ln.split()):
            words.append([100 + 60 * k, 100 + 50 * n, 40, 30, t, n, 1])
    return {'words': words, 'sent': [[0, len(words)]], 'clause': [[0, len(words)]], 'blocks': [[0, 1]]}


class NumbersTest(unittest.TestCase):
    def test_in_the_names(self):
        self.assertEqual([tracks.track_of(n) for n in ('AEF3e_Level_3_SB_1.26.mp3', 'AEF3e_Level_3_WB_10.1.mp3', 'cd2-07.MP3', 'intro.mp3')],
                         [(1, 26), (10, 1), (2, 7), None])

    def test_on_the_pages(self):
        doc = page('b 01.26 Watch or listen to Jenny.', 'Then listen again 1.27 and check.', 'It costs 2.5 or 1.3 dollars.', '1.2 Listen and repeat.')
        self.assertEqual([t for t, _, _ in tracks.marks(doc)], [(1, 26), (1, 27), (1, 2)])  # (not 2.5, 1.3: decimals in a line)
        self.assertTrue(tracks.marks(doc)[0][2])  # (01.26: its ⊙ read as 0)


    def test_dashed_label_beside_the_loudspeaker(self):
        # The Chinese books print "15-4" small after the heading (track 15.04); a range in a sentence is not one.
        doc = page('二 生词 Shengci New Words 15-4', 'He read pages 3-4 today')
        doc['words'][5][3] = 12  # (the label is smaller than the words before it)
        self.assertEqual([t for t, _, _ in tracks.marks(doc)], [(15, 4)])
        self.assertEqual([t for t, _, _ in tracks.marks(page('15-3'))], [(15, 3)])

    def test_a_word_list(self):
        # One recording for each word of a word list, "121. 等到.mp3" (in folders by unit or not): beside its number and word.
        self.assertEqual([tracks.entry_of(n) for n in ('121. 等到.mp3', '1. 啊.mp3', '125-地铁.MP3', 'Unit 7/126 地铁站.mp3',
                                                      '130.東北.mp3', 'AEF_SB_1.26.mp3', '01.mp3', 'intro.mp3')],
                         [(121, '等到'), (1, '啊'), (125, '地铁'), (126, '地铁站'), (130, '東北'), None, None, None])
        docs = {'40': page('目标词语 Target words', '121.等到 122.等于 123.低', '速记 Quick memory',
                           '121 等到 dĕngdào prep. by the time', '有的人 等到 病了 才', '122 等 于 děngyú v. be equal to'),
                '41': page('l23 低 dī adj. low', '1 2 3 4', '124 地救 dìqiú n. earth', '7')}  # (l23: 1 read as l; 124: one character read wrongly)
        names = ('121. 等到.mp3', '122. 等于.mp3', '123. 低.mp3', '124. 地球.mp3', '140. 懂.mp3', '1. 啊.mp3', '7. 办.mp3')
        items = [{'file': f'{k}.mp3', 'name': name, 'kind': 'audio', 'track': None} for k, name in enumerate(names)]
        out, unplaced = tracks.buttons(items, docs, lambda f: f'/m/{f}')
        x = round(100 - 0.7 * 30)
        self.assertEqual({n: [(a['title'], a['x'], a['y']) for a in b] for n, b in out.items()},
                         {'40': [('121. 等到', x, 265), ('122. 等于', x, 365),  # (beside the entry, not in the table above it)
                                 ('123. 低', round(220 - 0.7 * 30), 165)],  # (only in the table on this page)
                          '41': [('123. 低', x, 115), ('124. 地球', x, 215)]})
        self.assertEqual([it['name'] for it in unplaced], ['140. 懂.mp3', '1. 啊.mp3', '7. 办.mp3'])  # (not "1 2 3 4", nor a page's number)

    def test_small_print_read_again(self):
        # "02-1" read again bigger (ocr.small_print), as OCR may read its 0 (O); not words or one digit.
        self.assertEqual([tracks.label_of(t) for t in ('02-1', 'O2-1', '(02-4)', '15—3', '»)02-1', '©02-3', 'oot', '2-', 'O-l', '1-2-3', 'Ab3-4', '02-1.')],
                         [(2, 1), (2, 1), (2, 4), (15, 3), (2, 1), (2, 3), None, None, None, None, None, (2, 1)])
        items = [{'file': f'{k}.mp3', 'name': f'HJC3-2A-02-{k}.mp3', 'kind': 'audio', 'track': [2, k]} for k in (1, 2, 3)]
        docs = {'38': page('大 夫 你 怎 么 了', '02-3'), '39': page('病 人 拉 了')}  # (02-3 in the page's text: found there, as before)
        small = {'38': [['02-1', 700, 300, 40, 12], ['02-3', 100, 150, 40, 12]],
                 '39': [['02-2', 600, 200, 44, 13], ['12-1', 50, 50, 40, 30], ['02-1', 10, 10, 40, 29]]}
        out, unplaced = tracks.buttons(items, docs, lambda f: f'/m/{f}', small)
        self.assertEqual({n: [(a['title'], a['x'], a['y']) for a in b] for n, b in out.items()},
                         {'38': [('Track 2.03', round(100 - 0.7 * 30), 165), ('Track 2.01', round(700 - 0.7 * 12), 306)],
                          '39': [('Track 2.02', round(600 - 0.7 * 13), round(200 + 6.5))]})  # (as big as the words: a number in the text)
        self.assertEqual(unplaced, [])


class BookTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-tracks-test-')
        self.old_conn, db._conn = db._conn, None
        self.patches = [mock.patch.object(db, 'DATA', self.tmp.name), mock.patch.object(library, 'BOOKS', str(Path(self.tmp.name) / 'books'))]
        for patch in self.patches:
            patch.start()
        self.user = {'id': db.LOCAL_USER, 'name': 'You', 'admin': True}
        b = library.create(self.user, {'kind': 'pdf', 'title': 'With audio', 'importOptions': {'language': 'en'}})
        self.bid = b['id']
        Path(library.folder(self.bid, 'text')).mkdir(parents=True)
        for n, doc in ((1, page('b 01.26 Watch or listen.')), (2, page('1.2 Listen and repeat.', 'Audioscript 1.26'))):
            Path(library.folder(self.bid, 'text', f'{n}.json')).write_text(json.dumps(doc), encoding='utf-8')
        # An old app's button on page 2 (imported): it stays.
        Path(library.folder(self.bid, 'migration-assets.json')).write_text(json.dumps(
            {'version': 1, 'pages': {'2': [{'t': 'link', 'x': 5, 'y': 5, 'title': 'p.1', 'page': '1'}]}}), encoding='utf-8')
        db.run("UPDATE books SET status = 'ready', pages = ? WHERE id = ?",
               (json.dumps([{'n': '1', 'w': 1600, 'h': 2200}, {'n': '2', 'w': 1600, 'h': 2200}]), self.bid))

    def tearDown(self):
        if db._conn is not None:
            db._conn.close()
        db._conn = self.old_conn
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def test_added_placed_taken_out(self):
        b = library.get(self.bid)
        for name, data in (('AEF_SB_1.26.mp3', b'ID3 one'), ('AEF_SB_1.02.mp3', b'ID3 two'), ('AEF_SB_9.99.mp3', b'ID3 three'), ('notes.txt', b'x')):
            if name.endswith('.txt'):
                with self.assertRaisesRegex(library.LibraryError, 'Only audio and video'):
                    library.add_track(b, self.user, name, data)
            else:
                library.add_track(b, self.user, name, data)
        info = library.place_tracks(b)
        self.assertEqual((info['files'], info['placed'], info['unplaced']), (3, 2, ['AEF_SB_9.99.mp3']))
        full = library.full(library.get(self.bid), self.user)
        one, two = (p['a'] for p in full['pages'])
        self.assertEqual([(a['t'], a['title']) for a in one], [('audio', 'Track 1.26')])
        self.assertEqual(one[0]['x'], round(160 + 0.45 * 30), 'over the ⊙ (in the word: 01.26)')
        self.assertEqual(sorted(a['title'] for a in two), ['Track 1.02', 'Track 1.26', 'p.1'])  # (1.26 again: in the audioscript)
        src = one[0]['src']
        self.assertTrue(src.startswith(f'/lib/{self.bid}/migration-media/') and Path(library.folder(self.bid, 'migration-media', src.split('/')[-1])).read_bytes() == b'ID3 one')
        self.assertEqual(library.place_tracks(library.get(self.bid))['placed'], 2, 'placed again: the same, once')
        self.assertEqual(len(library.full(library.get(self.bid), self.user)['pages'][0]['a']), 1)
        # Taken out: their files and buttons; the old app's button stays.
        info = library.remove_tracks(library.get(self.bid))
        self.assertEqual(info['files'], 0)
        one, two = (p['a'] for p in library.full(library.get(self.bid), self.user)['pages'])
        self.assertEqual((one, [a['title'] for a in two]), ([], ['p.1']))
        self.assertEqual(list(Path(library.folder(self.bid, 'migration-media')).iterdir()), [])

    def test_changed_by_hand(self):
        """Play buttons put, moved and taken away by hand: kept so when the buttons are placed again."""
        b = library.get(self.bid)
        for name in ('AEF_SB_1.26.mp3', 'AEF_SB_1.02.mp3', 'AEF_SB_4.01.mp3'):
            library.add_track(b, self.user, name, f'ID3 {name}'.encode())
        info = library.place_tracks(b)
        self.assertEqual(info['unplaced'], ['AEF_SB_4.01.mp3'])
        self.assertEqual([(it['title'], it['placed']) for it in info['items']], [('Track 1.26', True), ('Track 1.02', True), ('Track 4.01', False)])
        file = {it['title']: it['file'] for it in info['items']}
        buttons = lambda n: library.full(library.get(self.bid), self.user)['pages'][n - 1]['a']  # noqa: E731
        track126 = buttons(1)[0]

        # Put by hand: 4.01 (OCR did not read its number) where the owner clicked; kept on the page.
        spots = library.add_button(b, '1', file['Track 4.01'], 300.4, 99999)
        self.assertEqual([(a['title'], a['x'], a['y'], a.get('manual')) for a in spots][-1], ('Track 4.01', 300, 2200, True))
        self.assertEqual(library.tracks_info(library.get(self.bid))['unplaced'], [])
        with self.assertRaisesRegex(library.LibraryError, 'Choose one of the recordings'):
            library.add_button(b, '1', 'not-a-file.mp3', 1, 1)
        with self.assertRaisesRegex(library.LibraryError, 'no such page'):
            library.add_button(b, '9', file['Track 4.01'], 1, 1)

        # Moved (off the number it covers): now as put by hand, there.
        spots = library.move_button(b, '1', track126['src'], [track126['x'], track126['y']], 150, 80)
        moved = next(a for a in spots if a['title'] == 'Track 1.26')
        self.assertEqual((moved['x'], moved['y'], moved.get('manual'), moved.get('added')), (150, 80, True, None))

        # Taken away (put in a wrong place): 1.26 in the audioscript of page 2; the link stays.
        on2 = next(a for a in buttons(2) if a['title'] == 'Track 1.26')
        spots = library.remove_button(b, '2', on2['src'], on2['x'], on2['y'])
        self.assertEqual(sorted(a['title'] for a in spots), ['Track 1.02', 'p.1'])
        with self.assertRaisesRegex(library.LibraryError, 'not on the page'):
            library.remove_button(b, '2', on2['src'], 0, 0)

        # Placed again (e.g. after adding more files): what was changed by hand stays so.
        library.place_tracks(library.get(self.bid))
        self.assertEqual(sorted((a['title'], a['x'], a['y']) for a in buttons(1)), [('Track 1.26', 150, 80), ('Track 4.01', 300, 2200)])
        self.assertEqual(sorted(a['title'] for a in buttons(2)), ['Track 1.02', 'p.1'])
        info = library.tracks_info(library.get(self.bid))
        self.assertEqual((info['placed'], info['unplaced']), (3, []))
        library.add_track(library.get(self.bid), self.user, 'AEF_SB_1.26.mp3', b'ID3 AEF_SB_1.26.mp3')  # (added again)
        library.place_tracks(library.get(self.bid))
        self.assertEqual(sorted(a['title'] for a in buttons(2)), ['Track 1.02', 'p.1'], 'not put back where it was taken away')

        # A button taken away from its only page: its recording is told as on no page.
        only = next(a for a in buttons(1) if a['title'] == 'Track 4.01')
        library.remove_button(library.get(self.bid), '1', only['src'], only['x'], only['y'])
        self.assertEqual(library.tracks_info(library.get(self.bid))['unplaced'], ['AEF_SB_4.01.mp3'])

        # All taken out: those put by hand too; the old app's button stays.
        library.remove_tracks(library.get(self.bid))
        self.assertEqual((buttons(1), [a['title'] for a in buttons(2)]), ([], ['p.1']))

    def test_small_print_scanned(self):
        """A number printed too small for the page's OCR: the pages are read again bigger in the
        background, once (kept for the page's picture as it is), then the buttons are placed again."""
        from PIL import Image
        Path(library.folder(self.bid, 'pages')).mkdir(parents=True)
        for n in (1, 2):
            Image.new('RGB', (160, 220), 'white').save(library.folder(self.bid, 'pages', f'{n}.webp'))
        b = library.get(self.bid)
        library.add_track(b, self.user, 'HJC3-2A-02-1.mp3', b'ID3 02-1')
        self.assertEqual(library.place_tracks(b)['unplaced'], ['HJC3-2A-02-1.mp3'])
        read = []

        def small_print(png, language='eng'):
            with Image.open(png) as im:
                read.append(im.size)
            return [{'t': '02-1', 'x': 400, 'y': 600, 'w': 60, 'h': 20}, {'t': 'Listen', 'x': 0, 'y': 0, 'w': 90, 'h': 30}] if len(read) == 2 else []
        with mock.patch.object(library.ocr, 'engine', return_value='tesseract'), \
                mock.patch.object(library.ocr, 'installed', return_value={'en': 'eng'}), \
                mock.patch.object(library.ocr, 'small_print', side_effect=small_print):
            state = library.scan_labels(library.get(self.bid))
            self.assertIn(state['state'], ('working', 'done'))
            for _ in range(100):
                if library.label_scan(self.bid)['state'] != 'working':
                    break
                __import__('time').sleep(0.05)
            self.assertEqual(library.label_scan(self.bid), {'state': 'done', 'done': 2, 'total': 2})
            self.assertEqual(read, [(320, 440), (320, 440)], 'each page read once, twice as big')
            info = library.tracks_info(library.get(self.bid))
            self.assertEqual((info['placed'], info['unplaced']), (1, []))
            spot = next(a for p in library.full(library.get(self.bid), self.user)['pages'] for a in p['a'] if a['title'] == 'Track 2.01')
            self.assertEqual((spot['x'], spot['y']), (round(200 - 0.7 * 10), 305), 'beside its number, in the page’s pixels')
            library.scan_labels(library.get(self.bid))  # (all read: not again)
            self.assertEqual(len(read), 2)


if __name__ == '__main__':
    unittest.main()
