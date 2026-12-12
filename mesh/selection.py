"""Compare character candidates made from the same image at the same triangle budget."""


def pick_character(takes):
    takes = {name: t for name, t in takes.items() if not t.get("rig_failed")}
    if not takes:
        raise ValueError("None of the character takes could be rigged")
    # Don't trade a badly torn shell for good skinning. Allow small differences in triangulation.
    fewest = min(t["open_edges"] for t in takes.values())
    limit = fewest + max(50, fewest // 4)

    def risk(t):
        # A sleeve can bias the forearm centre. Use it as a warning, not a continuous score.
        return (t["open_edges"] > limit, t["max_stretch_mm"] > 100, t["forearm_cm"] > 2,
                not t["reference_detail"])

    best = min(map(risk, takes.values()))
    candidates = [name for name, t in takes.items() if risk(t) == best]
    # Treat similar counts of stretched edges as a tie and keep the more intact surface.
    stretched = min(takes[name]["stretched_edges"] for name in candidates)
    close = [name for name in candidates if takes[name]["stretched_edges"] <= stretched * 1.1]
    return min(close, key=lambda name: (takes[name]["open_edges"], takes[name]["max_stretch_mm"]))
