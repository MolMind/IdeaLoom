# dmgbuild writes Finder metadata without opening Finder or changing its preferences.
from os.path import join

app = defines["app"]
format = "UDZO"
files = [(app, "IdeaLoom.app")]
icon = join(app, "Contents/Resources/AppIcon.icns")
symlinks = {"Applications": "/Applications"}
background = defines["background"]
window_rect = ((160, 120), (680, 416))
icon_locations = {"IdeaLoom.app": (172, 188), "Applications": (508, 188)}
icon_size = 104
text_size = 13
