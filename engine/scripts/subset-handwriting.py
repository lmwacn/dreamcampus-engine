"""生成供离线单页、浏览器测试和普通 ES 模块共用的手写字库。"""
from base64 import b64encode
from io import BytesIO
from pathlib import Path
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
sources = Path(sys.argv[1])
han, brush = map(set, (root / 'scripts/handwriting.txt').read_text(encoding='utf-8').splitlines())
# 基本拉丁、希腊、西里尔、常用标点、上下标、数学、带圈数字和全角字符。
ranges = [(0x20, 0xff), (0x370, 0x4ff), (0x2000, 0x22ff), (0x2460, 0x2473),
          (0x25a0, 0x25ff), (0x3000, 0x303f), (0xff01, 0xff5e)]
symbols = {chr(i) for start, end in ranges for i in range(start, end + 1)} | set('ˣ✓✔✗✘★☆')
faces = {
    'CampusKai': ('LXGWWenKai', han | brush | symbols),
    'CampusHand': ('LongCang', han),
    'CampusRunning': ('ZhiMangXing', han),
    'CampusQuick': ('LiuJianMaoCao', han),
    'CampusBrush': ('MaShanZheng', brush),
    # 4、9 在 Kalam 中笔形近似，数字跟随文楷，与上下标保持一致。
    'CampusLatin': ('Kalam', set(map(chr, range(32, 127))) - set('0123456789')),
    'CampusCyrillic': ('BadScript', set(map(chr, range(0x400, 0x500)))),
}
licenses, rows = [], []
for alias, (name, chars) in faces.items():
    source = sources / (name + '-Regular.ttf')
    license_text = source.with_name(source.stem + '-OFL.txt').read_text(encoding='utf-8')
    licenses.append(license_text.split('\n\n', 1)[0].strip())
    font = TTFont(source, recalcTimestamp=False)
    required = chars - symbols if alias == 'CampusKai' else chars
    if alias not in ('CampusLatin', 'CampusCyrillic'):
        missing = required - set(map(chr, font.getBestCmap()))
        if missing:
            raise ValueError(f"{name} 字库缺字 {''.join(sorted(missing))}")
    options = subset.Options()
    options.hinting = False
    options.layout_features = []
    selector = subset.Subsetter(options)
    selector.populate(text=''.join(sorted(chars)))
    selector.subset(font)
    font.flavor = 'woff2'
    data = BytesIO()
    font.save(data)
    encoded = b64encode(data.getvalue()).decode('ascii')
    print(name, len(font.getBestCmap()), 'glyphs,', len(encoded), 'bytes')
    rows.append(f"  {alias}: '{encoded}',")
# 保留全部署名及共同许可。使用 /*! 使 esbuild 在单文件产物中保留该段。
notice = '\n'.join(licenses) + '\n\n' + license_text.split('\n\n', 1)[1]
code = '// 由 scripts/subset-handwriting.py 生成。\n/*!\n' + '\n'.join(line.rstrip() for line in notice.splitlines()).rstrip() + '\n*/\n'
code += 'export const handwritingFonts = {\n' + '\n'.join(rows) + '\n}\n'
(root / 'src/handwritingFonts.js').write_text(code, encoding='utf-8')
