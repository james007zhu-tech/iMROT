# invented signatures and an invented stamp, for tests and samples only
import cairocffi as cairo, math
INK=(0.07,0.13,0.36)
def sig(path, seed):
    s=cairo.ImageSurface(cairo.FORMAT_ARGB32, 520, 170); c=cairo.Context(s)
    c.translate(20,140); c.scale(1.9,1.9); c.set_source_rgba(*INK,0.95); c.set_line_width(2.4); c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_join(cairo.LINE_JOIN_ROUND)
    if seed==1:
        c.move_to(0,-8); c.curve_to(18,-62,44,-58,30,-18); c.curve_to(22,6,58,-52,74,-30); c.curve_to(84,-14,62,-4,82,-22); c.curve_to(96,-36,104,-30,100,-14); c.curve_to(112,-40,132,-36,126,-16); c.curve_to(150,-30,176,-34,214,-40); c.stroke(); c.move_to(20,2); c.curve_to(80,-6,150,-4,200,-12); c.stroke()
    else:
        c.move_to(0,-30); c.curve_to(30,-70,60,-10,36,-6); c.curve_to(10,-2,40,-64,78,-44); c.curve_to(60,-20,96,-10,108,-36); c.curve_to(118,-56,132,-8,150,-30); c.curve_to(164,-46,170,-12,196,-26); c.curve_to(214,-34,228,-30,246,-44); c.stroke()
    s.write_to_png(path)
def stamp(path):
    s=cairo.ImageSurface(cairo.FORMAT_ARGB32, 420, 420); c=cairo.Context(s); c.translate(210,210); c.rotate(-0.12); c.set_source_rgba(0.12,0.31,0.75,0.72)
    c.set_line_width(11); c.arc(0,0,190,0,2*math.pi); c.stroke(); c.set_line_width(4); c.arc(0,0,166,0,2*math.pi); c.stroke()
    c.select_font_face("Liberation Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD); c.set_font_size(74); t="SAMPLE"; e=c.text_extents(t); c.move_to(-e[2]/2-e[0],-12); c.show_text(t)
    c.select_font_face("Noto Sans CJK SC", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD); c.set_font_size(58); t="公司章示意"; e=c.text_extents(t); c.move_to(-e[2]/2-e[0],70); c.show_text(t)
    s.write_to_png(path)
sig("/tmp/sealart/sig1.png",1); sig("/tmp/sealart/sig2.png",2); stamp("/tmp/sealart/stamp.png")
