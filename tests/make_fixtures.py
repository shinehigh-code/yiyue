# 生成端到端测试用的多格式样例文件（不参与打包）
from pathlib import Path
import zipfile, base64, io

out = Path(__file__).resolve().parent / 'fixtures'
out.mkdir(parents=True, exist_ok=True)

PNG_1PX = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZ0cAAAAAElFTkSuQmCC')

txt = (
    '第一章 初入江湖\n'
    '山雨欲来风满楼。\n'
    '他抬头看了看天色，低声道：“走吧。”\n'
    '\n'
    '第二章 夜色渐深\n'
    '长街灯火通明。\n'
    '（本章完）\n'
)
(out / 'sample.txt').write_text(txt, encoding='utf-8')
(out / 'sample-gbk.txt').write_bytes(txt.encode('gb18030'))
(out / 'sample-big5.txt').write_bytes(('第一章 風起\n這是一本繁體書。\n第二章 雲湧\n夜色溫柔，燈火未眠。\n').encode('big5', errors='replace'))

md = '''# Markdown 测试书

这是一段**加粗文字**和*斜体文字*，还有~~删除线~~与[链接](https://example.com)。

## 第一章 表格与代码

| 名称 | 数量 | 备注 |
| --- | --- | --- |
| 苹果 | 3 | 红色 |
| 香蕉 | 5 | 黄色 |

> 引用：读书百遍，其义自见。

- 列表项一
- 列表项二

```js
const answer = 42;
console.log(answer);
```

## 第二章 结尾

正文到这里结束。
'''
(out / 'sample.md').write_text(md, encoding='utf-8')

csv = '姓名,年龄,城市\n张三,28,北京\n李四,31,上海\n'
(out / 'sample.csv').write_text(csv, encoding='utf-8')
(out / 'sample.json').write_text('{\n  "书名": "JSON 测试",\n  "说明": "JSON 文件按纯文本阅读"\n}\n', encoding='utf-8')
(out / 'sample.log').write_text('[INFO] 启动成功\n[WARN] 这是一条日志\n', encoding='utf-8')
(out / 'sample.rtf').write_text(r'{\rtf1\ansi{\fonttbl\f0 Arial;}\f0\pard Hello RTF.\par \u31532?\u19968?\u31456? \u21021?\u20837?\u27743?\u28246?\par}', encoding='ascii')

html = '''<!DOCTYPE html><html><head><meta charset="utf-8"><title>HTML 测试书</title><style>body{color:red}</style><script>alert(1)</script></head>
<body><h1>第一章 网页导入</h1><p>这是来自 HTML 文件的正文，脚本与样式应当被清除。</p>
<h2>第二章 继续</h2><p>第二段内容。</p><img src="data:image/png;base64,''' + base64.b64encode(PNG_1PX).decode() + '''" alt="dot"></body></html>'''
(out / 'sample.html').write_text(html, encoding='utf-8')

# ---- DOCX ----
doc_xml = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 Word 测试</w:t></w:r></w:p>
<w:p><w:r><w:t>这是来自 DOCX 的正文，包含</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>粗体</w:t></w:r><w:r><w:t>与</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>斜体</w:t></w:r><w:r><w:t>。</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>格式</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>说明</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>DOCX</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>保留标题、表格、图片</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>第二章 Word 结尾</w:t></w:r></w:p>
<w:p><w:r><w:t>最后一段正文。</w:t></w:r></w:p>
<w:sectPr/></w:body></w:document>'''
rels = '''<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/></Relationships>'''
content_types = '''<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'''
core_xml = '''<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>DOCX 测试书</dc:title></cp:coreProperties>'''
with zipfile.ZipFile(out / 'sample.docx', 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', content_types)
    z.writestr('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>')
    z.writestr('word/document.xml', doc_xml)
    z.writestr('word/_rels/document.xml.rels', rels)
    z.writestr('word/media/pic.png', PNG_1PX)
    z.writestr('docProps/core.xml', core_xml)

# ---- EPUB ----
opf = '''<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EPUB 测试书</dc:title></metadata>
<manifest>
<item id="c1" href="chap1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="chap2.xhtml" media-type="application/xhtml+xml"/>
<item id="img" href="pic.png" media-type="image/png"/>
</manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>'''
chap1 = '''<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head><body><h1>第一章 EPUB 开始</h1><p>这是 EPUB 第一章的正文，图片应当被内联。</p><img src="pic.png" alt="dot"/></body></html>'''
chap2 = '''<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title></head><body><h1>第二章 EPUB 继续</h1><p>这是 EPUB 第二章的正文。</p></body></html>'''
with zipfile.ZipFile(out / 'sample.epub', 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('mimetype', 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    z.writestr('OEBPS/content.opf', opf)
    z.writestr('OEBPS/chap1.xhtml', chap1)
    z.writestr('OEBPS/chap2.xhtml', chap2)
    z.writestr('OEBPS/pic.png', PNG_1PX)

print('fixtures:', sorted(p.name for p in out.iterdir()))
