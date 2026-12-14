from reportlab.pdfgen import canvas
from reportlab.lib.colors import HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import simpleSplit
from pathlib import Path

OUT = Path('output/pdf/trade-software-ai-subscriptions-current-flow.pdf')
OUT.parent.mkdir(parents=True, exist_ok=True)
W, H = A4
c = canvas.Canvas(str(OUT), pagesize=A4)
c.setTitle('BMS Pro Trade - Software and AI Subscriptions')

NAVY = HexColor('#12223F'); BLUE = HexColor('#1558D6'); TEAL = HexColor('#00A992')
PURPLE = HexColor('#713BDA'); ORANGE = HexColor('#F07320'); INK = HexColor('#22314C')
MUTED = HexColor('#65738A'); PALE = HexColor('#F4F7FD'); BORDER = HexColor('#DCE4F2')

def text(x, y, value, size=10, color=INK, font='Helvetica'):
    c.setFillColor(color); c.setFont(font, size); c.drawString(x, y, value)

def wrapped(x, y, value, width, size=9, leading=13, color=INK, font='Helvetica'):
    for line in simpleSplit(value, font, size, width):
        text(x, y, line, size, color, font); y -= leading
    return y

def pill(x, y, label, color):
    width = max(68, 16 + len(label)*5.5)
    c.setFillColor(color); c.roundRect(x, y-4, width, 19, 9, fill=1, stroke=0)
    text(x+8, y+2, label, 8, white, 'Helvetica-Bold')

def heading(title, subtitle, page):
    c.setFillColor(NAVY); c.rect(0, H-116, W, 116, fill=1, stroke=0)
    text(39, H-43, 'BMS PRO TRADE  /  SUBSCRIPTIONS', 10, HexColor('#A8C6FF'), 'Helvetica-Bold')
    text(39, H-75, title, 22, white, 'Helvetica-Bold')
    text(39, H-96, subtitle, 10, HexColor('#DCE8FF'))
    c.setStrokeColor(BORDER); c.line(39, 39, W-39, 39)
    text(39, 24, 'Current implemented flow  |  December 2026', 8, MUTED)
    text(W-64, 24, str(page), 8, MUTED)

def card(x, y, w, h, title, price, detail, color, note):
    c.setFillColor(white); c.setStrokeColor(BORDER)
    c.roundRect(x, y-h, w, h, 12, fill=1, stroke=1)
    c.setFillColor(color); c.roundRect(x, y-42, w, 42, 12, fill=1, stroke=0)
    c.rect(x, y-42, w, 16, fill=1, stroke=0)
    text(x+14, y-27, title, 12, white, 'Helvetica-Bold')
    text(x+14, y-65, price, 15, INK, 'Helvetica-Bold')
    text(x+14, y-84, detail, 9, MUTED)
    wrapped(x+14, y-107, note, w-28, 8.5, 12)

heading('How the plans work now', 'Software access, AI minutes, staff seats and billing', 1)
text(39, H-148, '1  SOFTWARE ONLY', 11, BLUE, 'Helvetica-Bold')
text(39, H-167, 'Choose software without AI. Staff seats come from the selected software tier.', 9, MUTED)
gap=10; cw=(W-78-2*gap)/3
card(39, H-184, cw, 140, 'Starter', 'AU$29 / 28 days', '5 staff seats', BLUE, 'Software access. AI Agent is not included.')
card(39+cw+gap, H-184, cw, 140, 'Trade Pro', 'AU$99 / 28 days', '10 staff seats', PURPLE, 'Software access with the higher staff allowance.')
card(39+2*(cw+gap), H-184, cw, 140, '50 Staff', 'AU$299 / 28 days', '50 staff seats', ORANGE, 'Software access for a larger team.')

text(39, H-351, '2  AI AGENT PACKAGES', 11, TEAL, 'Helvetica-Bold')
text(39, H-370, 'Each AI package includes Starter software and 5 staff seats at no extra software charge.', 9, MUTED)
card(39, H-387, cw, 150, 'AI Starter', 'AU$299 / month', '2,000 AI minutes', TEAL, 'Starter software and 5 staff seats included free.')
card(39+cw+gap, H-387, cw, 150, 'AI Pro', 'AU$399 / month', '3,000 AI minutes', PURPLE, 'Starter software and 5 staff seats included free.')
card(39+2*(cw+gap), H-387, cw, 150, 'AI Premium', 'AU$599 / month', '5,000 AI minutes', ORANGE, 'Starter software and 5 staff seats included free.')

c.setFillColor(PALE); c.roundRect(39, H-662, W-78, 101, 12, fill=1, stroke=0)
pill(53, H-584, 'ONE AI ALLOWANCE', BLUE)
wrapped(53, H-606, 'AI time usage tracks the included, used and remaining minutes in a separate tab. Voice uses connected time; chat uses 0.5 minute per completed reply; AI email uses 1 minute per completed workflow.', W-106, 9, 14)
c.showPage()

heading('What happens when you change plans', 'The paths available to a business owner today', 2)
def step(y, n, title, body, color):
    c.setFillColor(color); c.circle(51, y-6, 13, fill=1, stroke=0)
    text(47, y-10, str(n), 10, white, 'Helvetica-Bold')
    text(77, y, title, 12, INK, 'Helvetica-Bold')
    wrapped(77, y-19, body, W-123, 9, 13, MUTED)

step(H-149, 1, 'Start with software, add AI later', 'The existing software subscription remains. A separate AI checkout adds the selected AI minute allowance after its paid invoice is verified.', BLUE)
step(H-230, 2, 'Start with AI, need more staff', 'Starter software and 5 seats are included. Buy Trade Pro for 10 total seats or the 50 Staff plan for 50 total seats. This is a separate full-price software charge; staff counts do not add together.', TEAL)
step(H-325, 3, 'View your subscriptions', 'Subscription shows the included Starter tier as Included FREE. AI Packages shows the AI plan. AI Time Usage shows minutes and usage.', PURPLE)
step(H-407, 4, 'Payment activation', 'AI Stripe checkout currently runs in sandbox mode. Stripe redirects back to Trade; Trade verifies the paid invoice before marking the AI subscription active.', ORANGE)

c.setFillColor(HexColor('#FFF4DB')); c.setStrokeColor(HexColor('#F5CD79'))
c.roundRect(39, H-646, W-78, 137, 12, fill=1, stroke=1)
text(54, H-531, 'STILL TO BUILD / VERIFY', 10, HexColor('#A65D07'), 'Helvetica-Bold')
wrapped(54, H-553, 'Main Trade AI subscriptions do not yet have a complete self-service cancel-and-switch flow. The intended rule is to keep AI features through the paid period, then continue on a chosen software plan. Renewal, failed-payment and period-end transition behavior still need end-to-end Stripe verification before customer rollout.', W-108, 9, 14)

c.setFillColor(PALE); c.roundRect(39, H-735, W-78, 66, 12, fill=1, stroke=0)
text(54, H-690, 'EXAMPLE', 9, BLUE, 'Helvetica-Bold')
wrapped(54, H-708, 'AI Starter: AU$299/month includes 2,000 AI minutes + Starter software + 5 seats. If 10 seats are needed, Trade Pro is a separate AU$99/28-day subscription.', W-108, 9, 13)
c.save()
print(OUT.resolve())
