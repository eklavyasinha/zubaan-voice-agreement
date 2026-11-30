from __future__ import annotations

from backend.models import Language, TermKey

EXACT_DISCLAIMER_EN = (
    "This is a record of what both people confirmed. It is not a legal contract or legal advice."
)
EXACT_DISCLAIMER_HI = (
    "यह दोनों लोगों द्वारा पुष्टि की गई बातों का रिकॉर्ड है। यह कोई कानूनी अनुबंध या कानूनी सलाह नहीं है।"
)

NEUTRAL_CLARIFICATION_EN = (
    "The two answers are different or not yet clear. Zubaan does not decide who is right. "
    "What could you both agree on?"
)
NEUTRAL_CLARIFICATION_HI = (
    "दोनों उत्तर अलग हैं या अभी स्पष्ट नहीं हैं। ज़ुबान यह तय नहीं करता कि कौन सही है। "
    "आप दोनों किस बात पर सहमत हो सकते हैं?"
)

SILENCE_CHECK_EN = "I did not hear an answer. Would you like to continue, pause, or stop?"
SILENCE_CHECK_HI = "मुझे कोई उत्तर नहीं सुनाई दिया। क्या आप जारी रखना, रुकना या बंद करना चाहेंगे?"

OFF_TOPIC_REDIRECT_EN = (
    "That did not seem to answer this specific work term. Please answer just for this term, or you can skip it."
)
OFF_TOPIC_REDIRECT_HI = (
    "यह इस काम की शर्त का उत्तर नहीं लगा। कृपया केवल इसी शर्त के बारे में बताएं, या आप इसे छोड़ सकते हैं।"
)

TERM_QUESTIONS: dict[TermKey, dict[Language, dict[str, str]]] = {
    "salary": {
        "en": {
            "title": "Monthly Salary",
            "prompt": "What monthly salary in rupees are you expecting or offering?",
            "hint": "For example: 10,000 rupees, 8k, or say if unsure.",
        },
        "hi": {
            "title": "मासिक वेतन",
            "prompt": "आप हर महीने कितने रुपये वेतन की उम्मीद कर रहे हैं या दे रहे हैं?",
            "hint": "जैसे: 10,000 रुपये, दस हज़ार, या अगर तय नहीं है तो बताएं।",
        },
    },
    "hours": {
        "en": {
            "title": "Daily Working Hours",
            "prompt": "How many hours of work per day are expected?",
            "hint": "For example: 8 hours, 4.5 hours, or 2 and a half hours.",
        },
        "hi": {
            "title": "दैनिक काम के घंटे",
            "prompt": "रोज़ाना कितने घंटे काम की उम्मीद है?",
            "hint": "जैसे: 8 घंटे, साढ़े चार घंटे, या ढाई घंटे।",
        },
    },
    "weekly_off": {
        "en": {
            "title": "Weekly Off",
            "prompt": "Which day or days of the week will be a weekly off, or will there be no weekly off?",
            "hint": "For example: Sunday, Sunday and Wednesday, or no weekly off.",
        },
        "hi": {
            "title": "साप्ताहिक छुट्टी",
            "prompt": "हफ्ते में किस दिन या किन दिनों छुट्टी रहेगी, या कोई साप्ताहिक छुट्टी नहीं होगी?",
            "hint": "जैसे: रविवार, रविवार और बुधवार, या कोई छुट्टी नहीं।",
        },
    },
    "paid_leave": {
        "en": {
            "title": "Paid Leave",
            "prompt": "How many days of paid leave per month are included?",
            "hint": "For example: 2 days per month, or 0 days.",
        },
        "hi": {
            "title": "सवेतन छुट्टी (पेड लीव)",
            "prompt": "महीने में कितने दिन की सवेतन छुट्टी शामिल होगी?",
            "hint": "जैसे: महीने में 2 दिन, या 0 दिन।",
        },
    },
    "duties": {
        "en": {
            "title": "Duties",
            "prompt": "Which household duties are included: cooking, sweeping, mopping, utensils, laundry, or any other work?",
            "hint": "Say all duties that apply. For other duties, mention what they are.",
        },
        "hi": {
            "title": "काम की ज़िम्मेदारियाँ",
            "prompt": "कौन-कौन से काम शामिल होंगे: खाना बनाना, झाड़ू, पोंछा, बर्तन, कपड़े धोना, या कोई और काम?",
            "hint": "जो भी काम शामिल हैं वे सब बताएं। अगर कोई अन्य काम है तो वह भी बताएं।",
        },
    },
    "advance": {
        "en": {
            "title": "Advance & Repayment",
            "prompt": "Will there be any salary advance? If yes, how much and how will it be repaid?",
            "hint": "For example: No advance, or 5,000 rupees repaid by 1,000 monthly deduction or lump sum.",
        },
        "hi": {
            "title": "एडवांस और वापसी",
            "prompt": "क्या कोई वेतन एडवांस होगा? अगर हाँ, तो कितना और वह कैसे वापस होगा?",
            "hint": "जैसे: कोई एडवांस नहीं, या 5,000 रुपये हर महीने 1,000 कटौती या एकमुश्त वापसी।",
        },
    },
    "notice_period": {
        "en": {
            "title": "Notice Period",
            "prompt": "How many days of notice should be given before ending the work arrangement?",
            "hint": "For example: 15 days, 1 month (normalized as 30 days), or 0 days.",
        },
        "hi": {
            "title": "नोटिस अवधि",
            "prompt": "काम बंद करने से पहले कितने दिन का नोटिस दिया जाएगा?",
            "hint": "जैसे: 15 दिन, 1 महीना (प्रोटोटाइप में 30 दिन माना जाएगा), या 0 दिन।",
        },
    },
}
