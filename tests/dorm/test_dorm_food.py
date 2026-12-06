# Filter is upstream code without annotations, its members are Unknown to pyright strict
# pyright: reportUnknownMemberType=false, reportUnknownVariableType=false, reportUnknownArgumentType=false
import numpy as np
from numpy.typing import NDArray

from module.dorm.dorm import FOOD_FEED_AMOUNT, FOOD_FILTER, Food
from module.ocr.letters import keep_widest_letter_group


def _feeds(filter_string: str) -> list[int]:
    FOOD_FILTER.load(filter_string)
    food = [Food(feed, 1) for feed in FOOD_FEED_AMOUNT]
    return [int(f.feed) for f in FOOD_FILTER.apply(food)]


def test_filter_greater_than():
    assert _feeds('1000 > 2000 > 3000 > 5000 > 10000 > 20000') == FOOD_FEED_AMOUNT


def test_filter_less_than_is_reversed():
    assert _feeds('20000 < 10000 < 5000 < 3000 < 2000 < 1000') == FOOD_FEED_AMOUNT


def test_filter_fullwidth_less_than():
    assert _feeds('2000＜1000') == [1000, 2000]


def _letter_columns(blocks: list[tuple[int, int]]) -> tuple[int, int]:
    """
    Returns:
        First and last column that keeps letters, for black letter blocks on a white 47x25
        image, the size of a food amount on screen after extract_letters().
    """
    image: NDArray[np.uint8] = np.full((25, 47), 255, dtype=np.uint8)
    for x0, x1 in blocks:
        image[5:20, x0:x1] = 0
    columns = np.flatnonzero((keep_widest_letter_group(image, gap=4) < 128).any(axis=0))
    return int(columns.min()), int(columns.max())


def test_food_amount_drops_left_icon_fragment():
    # icon fragment at 2-7, number 1947 at 14-44 with 1px digit gaps
    assert _letter_columns([(2, 8), (14, 21), (22, 29), (30, 37), (38, 45)]) == (14, 44)


def test_food_amount_keeps_contiguous_number():
    assert _letter_columns([(10, 17), (18, 25), (26, 33), (34, 41)]) == (10, 40)


def test_food_amount_drops_right_fragment():
    assert _letter_columns([(2, 9), (10, 17), (18, 25), (40, 44)]) == (2, 24)
