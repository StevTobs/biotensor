"""BT-04.04.12 Which Project Classes the ready-made COCO detector can suggest.

A Class matches when its name (English or common Thai, case / spacing / plural ignored) names one of the 80 COCO
objects. One Class may collect several COCO objects (e.g. "vehicle" = car + truck + bus + motorcycle).
"""

from __future__ import annotations

import re

COCO_80 = (
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light",
    "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard",
    "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
    "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
    "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard", "cell phone",
    "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase", "scissors", "teddy bear",
    "hair drier", "toothbrush",
)

_SYNONYMS: dict[str, tuple[str, ...]] = {
    "people": ("person",), "human": ("person",), "pedestrian": ("person",), "man": ("person",),
    "woman": ("person",), "worker": ("person",), "คน": ("person",), "บุคคล": ("person",), "คนเดินเท้า": ("person",),
    "bike": ("bicycle",), "จักรยาน": ("bicycle",),
    "automobile": ("car",), "รถยนต์": ("car",), "รถเก๋ง": ("car",),
    "motorbike": ("motorcycle",), "scooter": ("motorcycle",), "มอเตอร์ไซค์": ("motorcycle",),
    "รถจักรยานยนต์": ("motorcycle",),
    "plane": ("airplane",), "aeroplane": ("airplane",), "เครื่องบิน": ("airplane",),
    "รถบัส": ("bus",), "รถเมล์": ("bus",), "รถไฟ": ("train",), "รถบรรทุก": ("truck",), "lorry": ("truck",),
    "pickup": ("truck",), "เรือ": ("boat",), "ship": ("boat",),
    "vehicle": ("car", "truck", "bus", "motorcycle"), "ยานพาหนะ": ("car", "truck", "bus", "motorcycle"),
    "รถ": ("car", "truck", "bus"),
    "traffic signal": ("traffic light",), "ไฟจราจร": ("traffic light",), "สัญญาณไฟจราจร": ("traffic light",),
    "hydrant": ("fire hydrant",), "นก": ("bird",), "แมว": ("cat",), "หมา": ("dog",), "สุนัข": ("dog",),
    "ม้า": ("horse",), "แกะ": ("sheep",), "วัว": ("cow",), "ช้าง": ("elephant",), "หมี": ("bear",),
    "ม้าลาย": ("zebra",), "ยีราฟ": ("giraffe",), "กระเป๋าเป้": ("backpack",), "ร่ม": ("umbrella",),
    "bag": ("handbag",), "กระเป๋า": ("handbag", "backpack", "suitcase"), "กระเป๋าเดินทาง": ("suitcase",),
    "luggage": ("suitcase",), "ball": ("sports ball",), "ลูกบอล": ("sports ball",), "ว่าว": ("kite",),
    "ขวด": ("bottle",), "แก้ว": ("cup", "wine glass"), "mug": ("cup",), "ถ้วย": ("cup",), "ส้อม": ("fork",),
    "มีด": ("knife",), "ช้อน": ("spoon",), "ชาม": ("bowl",), "กล้วย": ("banana",), "แอปเปิล": ("apple",),
    "ส้ม": ("orange",), "แครอท": ("carrot",), "บรอกโคลี": ("broccoli",), "พิซซ่า": ("pizza",), "เค้ก": ("cake",),
    "โดนัท": ("donut",), "doughnut": ("donut",), "เก้าอี้": ("chair",), "sofa": ("couch",), "โซฟา": ("couch",),
    "plant": ("potted plant",), "ต้นไม้ในกระถาง": ("potted plant",), "เตียง": ("bed",), "table": ("dining table",),
    "โต๊ะ": ("dining table",), "ห้องน้ำ": ("toilet",), "ชักโครก": ("toilet",), "television": ("tv",),
    "tvmonitor": ("tv",), "monitor": ("tv",), "โทรทัศน์": ("tv",), "ทีวี": ("tv",), "notebook": ("laptop",),
    "โน้ตบุ๊ก": ("laptop",), "แล็ปท็อป": ("laptop",), "เมาส์": ("mouse",), "รีโมท": ("remote",),
    "คีย์บอร์ด": ("keyboard",), "phone": ("cell phone",), "mobile phone": ("cell phone",),
    "cellphone": ("cell phone",), "smartphone": ("cell phone",), "โทรศัพท์": ("cell phone",),
    "มือถือ": ("cell phone",), "ไมโครเวฟ": ("microwave",), "เตาอบ": ("oven",), "อ่างล้างมือ": ("sink",),
    "fridge": ("refrigerator",), "ตู้เย็น": ("refrigerator",), "หนังสือ": ("book",), "นาฬิกา": ("clock",),
    "แจกัน": ("vase",), "กรรไกร": ("scissors",), "ตุ๊กตาหมี": ("teddy bear",), "hair dryer": ("hair drier",),
    "ไดร์เป่าผม": ("hair drier",), "แปรงสีฟัน": ("toothbrush",),
}


def _norm(name: str) -> str:
    return re.sub(r"[\s_\-]+", " ", name.strip().lower())


def coco_names_for(name: str) -> tuple[str, ...]:
    """The COCO objects a Class name stands for (empty when it names none)."""
    n = _norm(name)
    for key in (n, n.replace(" ", ""), n[:-1] if n.endswith("s") else None, n[:-2] if n.endswith("es") else None):
        if not key:
            continue
        if key in COCO_80:
            return (key,)
        if key in _SYNONYMS:
            return _SYNONYMS[key]
    return ()


def match(classes: list[str]) -> dict[str, str]:
    """COCO object -> Project Class. The first Class wins when two Classes claim the same object."""
    out: dict[str, str] = {}
    for c in classes:
        for coco in coco_names_for(c):
            out.setdefault(coco, c)
    return out
