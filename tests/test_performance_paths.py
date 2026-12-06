# These tests call upstream ALAS classes without type annotations.
# pyright: reportUnknownMemberType=false, reportUnknownArgumentType=false, reportUnknownVariableType=false
# pyright: reportPrivateUsage=false
from itertools import product
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from module.device.screenshot import Screenshot
from module.equipment.equipment_change import EquipmentChange
from module.map.fleet import Fleet
from module.map.map_base import CampaignMap
from module.map.utils import match_movable


def test_movable_assignment_keeps_legacy_tie_order() -> None:
    before = [(0, 1), (2, 1)]
    after = [(1, 0), (1, 2)]
    assert match_movable(before, [], after, []) == (before, after)
    assert match_movable([], before, after, []) == (before, after)
    assert match_movable([], before, [], after) == ([], [])


def test_movable_assignment_keeps_order_on_dense_ties() -> None:
    before = [(0, y) for y in range(4)]
    after = [(x, 1) for x in range(4)]
    unmatched = len(after)
    # All complete assignments have the same movement cost. Use the legacy sort
    # to pick the first one, since NumPy's default sort does not guarantee tie order.
    candidates = np.array([
        cols for cols in product(range(unmatched + 1), repeat=len(before))
        if len(set(cols) - {unmatched}) == len(before) - cols.count(unmatched)
    ])
    first = np.argsort(candidates.sum(axis=1))[0]
    assert match_movable(before, [], after, [], fleet_step=6) == (before, [after[i] for i in candidates[first]])


def test_roadblocks_keep_order_and_refresh_accessibility() -> None:
    class TestFleet(Fleet):
        def __init__(self) -> None:
            self.map = CampaignMap()
            self.map.shape = 'C2'
            self.map.grid_connection_initial()
            self.fleet_1_location = (0, 0)
            self.fleet_2_location = (0, 1)
            self.fleet_current_index = 1
            object.__setattr__(self, 'config', SimpleNamespace(MAP_HAS_FORTRESS=False, MAP_HAS_AMBUSH=False))

    fleet = TestFleet()
    first = fleet.map[(1, 0)]
    second = fleet.map[(1, 1)]
    first.is_enemy = second.is_enemy = True
    destination = fleet.map[(2, 0)]
    destination.is_boss = True
    fleet.find_path_initial()
    assert not destination.is_accessible
    blocks = fleet.brute_find_roadblocks(destination)
    assert blocks is not None and blocks.location == [first.location]
    assert first.is_enemy and second.is_enemy and destination.is_accessible
    first.is_mechanism_block = second.is_mechanism_block = True
    fleet.find_path_initial()
    assert fleet.brute_find_roadblocks(destination, fleet=2) is None
    assert fleet.fleet_current_index == 1


def test_dedither_cache_keeps_independent_frames(monkeypatch: pytest.MonkeyPatch) -> None:
    screenshot = object.__new__(Screenshot)
    raw = np.full((8, 8, 3), 42, np.uint8)
    calls: list[tuple[int, ...]] = []

    def denoise(image: np.ndarray[tuple[int, ...], np.dtype[np.uint8]], **kwargs: object) -> np.ndarray[tuple[int, ...], np.dtype[np.uint8]]:
        calls.append(image.shape)
        return image + 1

    monkeypatch.setattr(cv2, 'fastNlMeansDenoising', denoise)
    first = screenshot._dedither(raw)
    first[:] = 0
    second = screenshot._dedither(raw.copy())
    assert np.all(second == 43)
    second[:] = 0
    assert np.all(screenshot._dedither(raw) == 43)
    assert len(calls) == 1
    assert np.all(screenshot._dedither(raw + 1) == 44)
    assert len(calls) == 2


def test_equipment_keeps_full_search_order_with_duplicate_slots() -> None:
    template = np.random.default_rng(7).integers(0, 256, (12, 12, 3), dtype=np.uint8)
    frame = np.zeros((80, 80, 3), np.uint8)
    frame[50:62, 40:52] = template
    equipment = object.__new__(EquipmentChange)
    object.__setattr__(equipment, 'device', SimpleNamespace(screenshot=lambda: frame))
    equipment.equipment_list = {0: template}
    assert equipment._match_equipment(0) == (40, 50)
    frame[10:22, 15:27] = template
    _, _, _, expected = cv2.minMaxLoc(cv2.matchTemplate(frame, template, cv2.TM_CCOEFF_NORMED))
    assert equipment._match_equipment(0) == expected
