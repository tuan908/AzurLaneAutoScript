import numpy as np

from module.dorm.dorm import FOOD_FEED_AMOUNT, FOOD_FILTER, Food, OcrDormFoodAmount


def _food(amounts):
    return [Food(f, a) for f, a in zip(FOOD_FEED_AMOUNT, amounts)]


def test_filter_greater_than():
    FOOD_FILTER.load('1000 > 2000 > 3000 > 5000 > 10000 > 20000')
    assert [f.feed for f in FOOD_FILTER.apply(_food([1] * 6))] == FOOD_FEED_AMOUNT


def test_filter_less_than_is_reversed():
    FOOD_FILTER.load('20000 < 10000 < 5000 < 3000 < 2000 < 1000')
    assert [f.feed for f in FOOD_FILTER.apply(_food([1] * 6))] == FOOD_FEED_AMOUNT


def test_filter_fullwidth_less_than():
    FOOD_FILTER.load('2000＜1000')
    assert [f.feed for f in FOOD_FILTER.apply(_food([1] * 6))] == [1000, 2000]


def _ocr():
    return OcrDormFoodAmount.__new__(OcrDormFoodAmount)


def _image(blocks, width=47, height=25):
    # White letters on dark background, as on screen
    image = np.zeros((height, width, 3), dtype=np.uint8)
    for x0, x1 in blocks:
        image[5:20, x0:x1] = 255
    return image


def _pre(blocks):
    ocr = _ocr()
    ocr.letter = (255, 255, 255)
    ocr.threshold = 128
    out = ocr.pre_process(_image(blocks))
    return np.where((out < 128).any(axis=0))[0]


def test_food_amount_drops_left_icon_fragment():
    # icon fragment at 2-7, number 1947 at 14-45 with 1px digit gaps
    cols = _pre([(2, 8), (14, 21), (22, 29), (30, 37), (38, 45)])
    assert cols.min() == 14 and cols.max() == 44


def test_food_amount_keeps_contiguous_number():
    cols = _pre([(10, 17), (18, 25), (26, 33), (34, 41)])
    assert cols.min() == 10 and cols.max() == 40


def test_food_amount_drops_right_fragment():
    cols = _pre([(2, 9), (10, 17), (18, 25), (40, 44)])
    assert cols.min() == 2 and cols.max() == 24
