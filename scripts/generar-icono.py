"""Regenera build/icon.png y build/icon.ico desde PePOS_icon.png (requiere Pillow; no es dependencia del proyecto).
Recorta el margen transparente, deja un 4 % de aire y lo centra en un cuadrado."""
from PIL import Image
import os

raiz = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
im = Image.open(os.path.join(raiz, 'PePOS_icon.png')).convert('RGBA')
caja = im.getchannel('A').getbbox()
im = im.crop(caja)
lado = int(max(im.size) * 1.08)
lienzo = Image.new('RGBA', (lado, lado), (0, 0, 0, 0))
lienzo.paste(im, ((lado - im.width) // 2, (lado - im.height) // 2), im)
os.makedirs(os.path.join(raiz, 'build'), exist_ok=True)
lienzo.resize((512, 512), Image.LANCZOS).save(os.path.join(raiz, 'build', 'icon.png'))
grande = lienzo.resize((256, 256), Image.LANCZOS)
grande.save(os.path.join(raiz, 'build', 'icon.ico'), sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
print('recorte', caja, '->', lado, 'px; icon.png 512, icon.ico 7 tamaños')
