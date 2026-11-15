import type { LanguageCode } from '../types/index.ts';

export const TRANSLATIONS: Record<
  LanguageCode,
  {
    tagline: string;
    nav: {
      howItWorks: string;
      features: string;
      useCases: string;
      pricing: string;
      order: string;
      activate: string;
      faq: string;
      contact: string;
      login: string;
      dashboard: string;
    };
    hero: {
      headline: string;
      subheading: string;
      ctaPrimary: string;
      ctaSecondary: string;
    };
    howItWorksTitle: string;
    steps: Array<{ num: string; title: string; desc: string }>;
    scan: {
      title: string;
      subtitle: string;
      selectIssue: string;
      addDetails: string;
      sendAlert: string;
      privacyNotice: string;
      emergencyDisclaimer: string;
      submittedTitle: string;
      openChat: string;
    };
    dashboard: {
      overview: string;
      vehicles: string;
      family: string;
      tags: string;
      activate: string;
      alerts: string;
      messages: string;
      emergency: string;
      documents: string;
      orders: string;
      settings: string;
      organization: string;
      admin: string;
      logout: string;
    };
  }
> = {
  en: {
    tagline: 'Scan. Alert. Connect.',
    nav: {
      howItWorks: 'How It Works',
      features: 'Features',
      useCases: 'Use Cases',
      pricing: 'Pricing',
      order: 'Buy QR',
      activate: 'Activate Tag',
      faq: 'FAQ',
      contact: 'Contact',
      login: 'Sign In',
      dashboard: 'Dashboard',
    },
    hero: {
      headline: 'Let Anyone Reach You. Without Sharing Your Number.',
      subheading:
        'Your smarter way to stay connected with anyone who needs to contact you about your parked vehicle. One scan is all it takes.',
      ctaPrimary: 'Get Your QR',
      ctaSecondary: 'How It Works',
    },
    howItWorksTitle: 'Four Simple Steps to Private Vehicle Contact',
    steps: [
      {
        num: '01',
        title: 'Register Your Vehicle',
        desc: 'Create one account and add your car, bike, scooter, or family vehicles.',
      },
      {
        num: '02',
        title: 'Get Your QR Sticker',
        desc: 'Order a physical windshield sticker with a sealed Activation PIN or download a digital QR immediately.',
      },
      {
        num: '03',
        title: 'Someone Scans Your QR',
        desc: 'Anyone can scan using their regular smartphone camera—no app or login required.',
      },
      {
        num: '04',
        title: 'Receive a Private Alert',
        desc: 'Get notified instantly and reply via anonymous two-way messaging without exposing your mobile number.',
      },
    ],
    scan: {
      title: 'Vehicle Contact',
      subtitle: 'Select the issue below to alert the vehicle owner privately.',
      selectIssue: 'What is the issue?',
      addDetails: 'Optional Location & Details',
      sendAlert: 'Send Private Alert',
      privacyNotice: 'Your identity and mobile number are not shared with the vehicle owner.',
      emergencyDisclaimer:
        'For immediate threats to life, injury, fire or trapped persons, contact emergency services (112) or local security first. CarPing is an additional notification channel, not a replacement for emergency assistance.',
      submittedTitle: 'Your CarPing alert has been submitted successfully.',
      openChat: 'Open Anonymous Conversation',
    },
    dashboard: {
      overview: 'Overview',
      vehicles: 'My Vehicles',
      family: 'My Family',
      tags: 'QR Tags',
      activate: 'Activate Sticker',
      alerts: 'Alerts',
      messages: 'Messages',
      emergency: 'Emergency Contacts',
      documents: 'Documents',
      orders: 'Orders',
      settings: 'Settings',
      organization: 'Organization',
      admin: 'Super Admin',
      logout: 'Logout',
    },
  },
  hi: {
    tagline: 'स्कैन करें। अलर्ट भेजें। जुड़ें।',
    nav: {
      howItWorks: 'यह कैसे काम करता है',
      features: 'विशेषताएँ',
      useCases: 'उपयोग के क्षेत्र',
      pricing: 'कीमतें',
      order: 'QR खरीदें',
      activate: 'स्टीकर सक्रिय करें',
      faq: 'सवाल-जवाब',
      contact: 'संपर्क',
      login: 'लॉग इन',
      dashboard: 'डैशबोर्ड',
    },
    hero: {
      headline: 'कोई भी आपसे संपर्क करे। आपका नंबर साझा किए बिना।',
      subheading:
        'आपके पार्क किए गए वाहन के बारे में किसी से भी सुरक्षित रूप से जुड़ने का स्मार्ट तरीका। बस एक स्कैन काफी है।',
      ctaPrimary: 'अपना QR प्राप्त करें',
      ctaSecondary: 'यह कैसे काम करता है',
    },
    howItWorksTitle: 'निजी वाहन संपर्क के चार आसान चरण',
    steps: [
      {
        num: '01',
        title: 'अपना वाहन पंजीकृत करें',
        desc: 'एक खाता बनाएं और अपनी कार, बाइक, स्कूटर या पारिवारिक वाहन जोड़ें।',
      },
      {
        num: '02',
        title: 'अपना QR स्टीकर प्राप्त करें',
        desc: 'सुरक्षित एक्टिवेशन पिन के साथ भौतिक स्टीकर ऑर्डर करें या तुरंत डिजिटल QR डाउनलोड करें।',
      },
      {
        num: '03',
        title: 'कोई आपका QR स्कैन करता है',
        desc: 'कोई भी व्यक्ति अपने सामान्य फोन कैमरे से स्कैन कर सकता है—किसी ऐप की आवश्यकता नहीं।',
      },
      {
        num: '04',
        title: 'निजी अलर्ट प्राप्त करें',
        desc: 'तुरंत सूचना पाएं और अपना मोबाइल नंबर दिखाए बिना गुमनाम चैट से जवाब दें।',
      },
    ],
    scan: {
      title: 'वाहन संपर्क',
      subtitle: 'वाहन मालिक को निजी रूप से सूचित करने के लिए समस्या चुनें।',
      selectIssue: 'समस्या क्या है?',
      addDetails: 'वैकल्पिक स्थान और विवरण',
      sendAlert: 'निजी अलर्ट भेजें',
      privacyNotice: 'आपकी पहचान और मोबाइल नंबर वाहन मालिक के साथ साझा नहीं किए जाते हैं।',
      emergencyDisclaimer:
        'जीवन, चोट, आग या किसी के फंसे होने जैसी तत्काल आपात स्थिति में पहले 112 या स्थानीय सुरक्षा से संपर्क करें।',
      submittedTitle: 'आपका CarPing अलर्ट सफलतापूर्वक भेज दिया गया है।',
      openChat: 'गुमनाम बातचीत खोलें',
    },
    dashboard: {
      overview: 'अवलोकन',
      vehicles: 'मेरे वाहन',
      family: 'मेरा परिवार',
      tags: 'QR टैग',
      activate: 'स्टीकर सक्रिय करें',
      alerts: 'अलर्ट',
      messages: 'संदेश',
      emergency: 'आपातकालीन संपर्क',
      documents: 'दस्तावेज़',
      orders: 'ऑर्डर',
      settings: 'सेटिंग्स',
      organization: 'संगठन',
      admin: 'सुपर एडमिन',
      logout: 'लॉग आउट',
    },
  },
  mr: {
    tagline: 'स्कॅन करा. अलर्ट पाठवा. संपर्क साधा.',
    nav: {
      howItWorks: 'हे कसे कार्य करते',
      features: 'वैशिष्ट्ये',
      useCases: 'वापराचे प्रकार',
      pricing: 'किंमती',
      order: 'QR खरेदी करा',
      activate: 'स्टीकर सक्रिय करा',
      faq: 'नेहमीचे प्रश्न',
      contact: 'संपर्क',
      login: 'लॉगिन',
      dashboard: 'डॅशबोर्ड',
    },
    hero: {
      headline: 'कोणालाही तुमच्याशी संपर्क साधू द्या. तुमचा नंबर शेअर न करता.',
      subheading:
        'पार्क केलेल्या वाहनाबद्दल कोणाशीही सुरक्षितपणे जोडले जाण्याचा स्मार्ट मार्ग. फक्त एक स्कॅन पुरेसा आहे.',
      ctaPrimary: 'तुमचा QR मिळवा',
      ctaSecondary: 'हे कसे कार्य करते',
    },
    howItWorksTitle: 'खाजगी वाहन संपर्काच्या चार सोप्या पायऱ्या',
    steps: [
      {
        num: '01',
        title: 'तुमचे वाहन नोंदवा',
        desc: 'एक खाते तयार करा आणि तुमची कार, बाईक, स्कूटर किंवा कुटुंबाची वाहने जोडा.',
      },
      {
        num: '02',
        title: 'तुमचा QR स्टीकर मिळवा',
        desc: 'सुरक्षित अ‍ॅक्टिव्हेशन पिनसह प्रत्यक्ष स्टीकर ऑर्डर करा किंवा तात्काळ डिजिटल QR डाउनलोड करा.',
      },
      {
        num: '03',
        title: 'कोणीतरी तुमचा QR स्कॅन करतो',
        desc: 'कोणतीही व्यक्ती सामान्य फोन कॅमेऱ्याने स्कॅन करू शकते—कोणत्याही अ‍ॅपची गरज नाही.',
      },
      {
        num: '04',
        title: 'खाजगी अलर्ट मिळवा',
        desc: 'त्वरित सूचना मिळवा आणि तुमचा मोबाईल नंबर न दाखवता निनावी चॅटद्वारे उत्तर द्या.',
      },
    ],
    scan: {
      title: 'वाहन संपर्क',
      subtitle: 'वाहन मालकाला खाजगीरित्या कळवण्यासाठी खालील समस्या निवडा.',
      selectIssue: 'काय समस्या आहे?',
      addDetails: 'पर्यायी ठिकाण आणि तपशील',
      sendAlert: 'खाजगी अलर्ट पाठवा',
      privacyNotice: 'तुमची ओळख आणि मोबाईल नंबर वाहन मालकासोबत शेअर केला जात नाही.',
      emergencyDisclaimer:
        'जीवितहानी, दुखापत, आग किंवा कोणी अडकल्यास प्रथम ११२ किंवा स्थानिक सुरक्षा रक्षकांशी संपर्क साधा.',
      submittedTitle: 'तुमचा CarPing अलर्ट यशस्वीरित्या पाठवला गेला आहे.',
      openChat: 'निनावी संवाद उघडा',
    },
    dashboard: {
      overview: 'आढावा',
      vehicles: 'माझी वाहने',
      family: 'माझे कुटुंब',
      tags: 'QR टॅग',
      activate: 'स्टीकर सक्रिय करा',
      alerts: 'अलर्ट्स',
      messages: 'संदेश',
      emergency: 'आपत्कालीन संपर्क',
      documents: 'कागदपत्रे',
      orders: 'ऑर्डर्स',
      settings: 'सेटिंग्ज',
      organization: 'संस्था',
      admin: 'सुपर अ‍ॅडमिन',
      logout: 'लॉगआउट',
    },
  },
};
