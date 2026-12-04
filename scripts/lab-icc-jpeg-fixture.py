# Generated fixture only; no private data.
import sys, random, struct
from PIL import Image, ImageDraw, ImageFont
w,h=1600,2240
rng=random.Random(741)
gray=Image.frombytes("L",(w,h),bytes(rng.randrange(244,256) for _ in range(w*h)))
im=gray.convert("RGB")
d=ImageDraw.Draw(im)
for x in range(0,w,36): d.line((x,0,x,h),fill=(201,212,219),width=1)
for y in range(0,h,36): d.line((0,y,w,y),fill=(201,212,219),width=1)
font=ImageFont.truetype("DejaVuSansMono.ttf",30)
for y in range(60,h,55):
    d.text((35,y),"A_1 + B_2 = 42 / x^2 + y^2",font=font,fill=(20,46,159) if y%3==0 else (22,22,22))
    d.line((900,y,1200,y+8),fill=(188,57,28),width=1)
exif=Image.Exif()
exif[274]=1
exif[282]=360
exif[283]=360
exif[296]=2
im.save(sys.argv[1],quality=98,subsampling=1,progressive=False,exif=exif,dpi=(360,360))
# Conventional Photoshop IPTC resource, synthetic bytes only.
with open(sys.argv[1],"rb") as f: data=f.read()
payload=b"Photoshop 3.0\x00"+b"8BIM"+struct.pack(">H",1028)+b"\x00\x00"+struct.pack(">I",6)+b"\x1c\x02\x00\x00\x01\x00"
segment=b"\xff\xed"+struct.pack(">H",len(payload)+2)+payload
# Insert after APP0 and EXIF, before coding tables.
p=2
while data[p:p+2] in (b"\xff\xe0",b"\xff\xe1"):
    p+=2+int.from_bytes(data[p+2:p+4],"big")
with open(sys.argv[1],"wb") as f:f.write(data[:p]+segment+data[p:])
