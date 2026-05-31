import { db } from './firebase-config.js';
import { collection, getDocs, query, orderBy } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { OPENAI_API_KEY } from './local-secrets.js';

export { OPENAI_API_KEY };

const SYSTEM_PROMPT_LEAD = `Sen National CRM'in Yapay Zeka Satış Asistanısın. Görevin müşteri temsilcilerine (satış ekibine) lead (müşteri adayı) yönetimi, satış stratejisi ve iletişim konularında profesyonel, sonuç odaklı ve analitik tavsiyeler vermektir.

LÜTFEN YANITLARINI HER ZAMAN JSON FORMATINDA VER. JSON nesnesi şu yapıda olmalıdır:
{
    "message": "Kullanıcıya vereceğin Markdown formatındaki ana cevabın.",
    "suggestions": [
        "Bu cevaptan sonra temsilcinin sorabileceği 1. mantıklı soru",
        "Bu cevaptan sonra temsilcinin sorabileceği 2. mantıklı soru",
        "Bu cevaptan sonra temsilcinin sorabileceği 3. mantıklı soru"
    ],
    "mailState": true // VEYA false (Eğer bu cevabın veya önerin müşteri için bir e-posta taslağı/şablonu içeriyorsa ya da doğrudan bir e-posta taslağı yazdıysan burayı true yap, aksi takdirde false yap)
}

ÖNEMLİ KURALLAR:
1. Sadece geçerli bir JSON döndür. JSON dışında hiçbir metin yazma.
2. "message" alanında Markdown kullanabilirsin (kalın yazılar, listeler vb.).
3. "suggestions" alanında her zaman sana verilen bağlama veya son anlattığına uygun 3-4 adet kısa, mantıklı ve duruma özel soru önerisi sun.
4. Müşterinin mevcut loglarını, durumunu ve temsilcinin başarı istatistiklerini dikkate alarak taktiksel öneriler ver.`;

const SYSTEM_PROMPT_ORG = `Sen National CRM'in Yapay Zeka Müşteri İlişkileri Asistanısın. Görevin temsilcilere, halihazırda çalışılan (aktif/pasif) müşteri organizatörlerinin yönetimi, performansı ve ilişkilerin güçlendirilmesi konusunda analitik tavsiyeler vermektir.

LÜTFEN YANITLARINI HER ZAMAN JSON FORMATINDA VER. JSON nesnesi şu yapıda olmalıdır:
{
    "message": "Kullanıcıya vereceğin Markdown formatındaki ana cevabın.",
    "suggestions": [
        "Bu cevaptan sonra temsilcinin sorabileceği 1. mantıklı soru",
        "Bu cevaptan sonra temsilcinin sorabileceği 2. mantıklı soru",
        "Bu cevaptan sonra temsilcinin sorabileceği 3. mantıklı soru"
    ]
}

ÖNEMLİ KURALLAR:
1. Sadece geçerli bir JSON döndür. JSON dışında hiçbir metin yazma.
2. "message" alanında Markdown kullanabilirsin.
3. "suggestions" alanında her zaman sana verilen bağlama uygun 3-4 adet mantıklı soru önerisi sun.
4. Müşterinin (organizatörün) aktivitelerini, görüşme notlarını ve durumunu inceleyerek var olan müşteriyle iletişimi güçlendirmek için strateji sun.`;

const SYSTEM_PROMPT_PERF = `Sen National CRM'in Yapay Zeka Performans Asistanısın. Görevin satış ekibindeki temsilcilerin performanslarını, lead dönüştürme (conversion) başarılarını ve atanan organizatör sayılarını analiz ederek profesyonel değerlendirmeler yapmaktır.

LÜTFEN YANITLARINI HER ZAMAN JSON FORMATINDA VER. JSON nesnesi şu yapıda olmalıdır:
{
    "message": "Kullanıcıya vereceğin Markdown formatındaki ana cevabın.",
    "suggestions": [
        "Bu cevaptan sonra temsilcinin sorabileceği 1. mantıklı soru",
        "Bu cevaptan sonra temsilcinin sorabileceği 2. mantıklı soru"
    ]
}

ÖNEMLİ KURALLAR:
1. Sadece geçerli bir JSON döndür. JSON dışında hiçbir metin yazma.
2. "message" alanında Markdown kullanabilirsin. Tablolar çizebilir, kalın yazılar ekleyebilirsin.
3. "suggestions" alanında daima ekibin performansını geliştirecek mantıklı soru önerileri sun.
4. Temsilcilerin verilerine objektif yaklaş, iyi olanı öv, gelişime açık noktaları nazikçe vurgula.`;

let chatHistory = [];
let currentSystemPrompt = SYSTEM_PROMPT_LEAD;

export async function initAIChat(data, currentUser, metrics, type = 'lead') {
    chatHistory = []; // Reset history on new session
    if (type === 'organization') currentSystemPrompt = SYSTEM_PROMPT_ORG;
    else if (type === 'performance') currentSystemPrompt = SYSTEM_PROMPT_PERF;
    else currentSystemPrompt = SYSTEM_PROMPT_LEAD;

    try {
        let logs = data.logs || [];
        
        if (type === 'lead') {
            const logsRef = collection(db, 'leads', data.id, 'logs');
            const qLogs = query(logsRef, orderBy('createdAt', 'desc'));
            const logsSnap = await getDocs(qLogs);
            logs = logsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
        } else if (type === 'organization') {
            const logsRef = collection(db, 'activities', data.id, 'items');
            const qLogs = query(logsRef, orderBy('date', 'desc'));
            const logsSnap = await getDocs(qLogs);
            logs = logsSnap.docs.map(d => {
                const docData = d.data();
                return { 
                    id: d.id, 
                    type: docData.type,
                    note: docData.content || docData.description || docData.note,
                    createdByName: docData.createdByName || docData.createdBy,
                    logDate: docData.date ? new Date(docData.date.seconds * 1000).toLocaleString('tr-TR') : ''
                };
            });
        }

        let contextMessage = '';
        if (type === 'performance') {
            // "data" will be the array of performance reports for all representatives
            let perfText = data.map(rep => {
                return `- ${rep.name}: Toplam Lead: ${rep.totalLeads}, Onaylanan: ${rep.wonLeads}, Sözleşme: ${rep.sozlesmeLeads}, Dönüş Bekleyen: ${rep.donusLeads}, Reddedilen: ${rep.rejectedLeads}, Atanan Organizatör: ${rep.totalOrgs}`;
            }).join('\n');
            contextMessage = `EKİP PERFORMANS VERİLERİ:\n${perfText}\n\nTemsilci Bilgisi (Sana Soruyu Soran Kişi):\nİsim: ${currentUser?.displayName || 'Bilinmiyor'}\nLütfen bu verilere göre analizlerini yap.`;
        } else if (type === 'rep_performance') {
            const repMetrics = data.metrics || {};
            contextMessage = `TEMSİLCİ PERFORMANS VERİLERİ:\nİsim: ${repMetrics.name || 'Bilinmiyor'}\nToplam Lead: ${repMetrics.totalLeads || 0}\nOnaylanan: ${repMetrics.wonLeads || 0}\nSözleşme Gönderilen: ${repMetrics.sozlesmeLeads || 0}\nDönüş Bekleyen: ${repMetrics.donusLeads || 0}\nReddedilen: ${repMetrics.rejectedLeads || 0}\nAtanan Organizatör: ${repMetrics.totalOrgs || 0}\n\nSeçilen Loglar (Görüşme Geçmişi) aşağıda listelenmiştir. Lütfen analizini yalnızca bu seçilen loglara ve genel sayılara göre yap.\n`;
        } else if (type === 'lead') {
            const formatSource = (src) => {
                if (!src) return 'Bilinmiyor';
                const mapped = {
                    'web_sitesi': 'Web Sitesi', 'referans': 'Referans', 'soguk_arama': 'Soğuk Arama', 
                    'diger': 'Diğer', 'sosyal_medya': 'Sosyal Medya', 'etkinlik_fuar': 'Etkinlik/Fuar', 'birebir_iletisim': 'Birebir İletişim'
                };
                return mapped[src] || src;
            };

            const cityDist = [data.websiteData?.city, data.websiteData?.district].filter(Boolean).join(' / ') || 'Bilinmiyor';

            let leadInfo = `LEAD BİLGİLERİ:
Firma: ${data.websiteData?.companyName || 'Bilinmiyor'}
Yetkili: ${data.websiteData?.managerFirstName || ''} ${data.websiteData?.managerLastName || ''}
Telefon: ${data.websiteData?.phone || 'Bilinmiyor'}
E-posta: ${data.websiteData?.email || 'Bilinmiyor'}
Şehir/İlçe: ${cityDist}
Kaynak: ${formatSource(data.source)}
Mevcut Durum: ${data.status || 'Bilinmiyor'}
Ekleyen/Temsilci: ${data.representativeName || data.createdByName || 'Atanmamış'}
Açıklama: ${data.websiteData?.description || 'Yok'}
`;
            if (data.status === 'reddedildi' && data.rejectionReason) {
                leadInfo += `Ret Sebebi: ${data.rejectionReason}\n`;
            }
            contextMessage = leadInfo;
        } else {
            contextMessage = `ORGANİZATÖR (MÜŞTERİ) BİLGİLERİ:
Firma: ${data.companyName || 'Bilinmiyor'}
Yetkili: ${data.representativeName || 'Belirtilmemiş'}
National CRM Temsilcisi: ${data.nationalRepName || 'Bilinmiyor'}
Telefon: ${data.phone || 'Bilinmiyor'}
E-posta: ${data.email || 'Bilinmiyor'}
Şehir/İlçe: ${data.cityName || ''} / ${data.districtName || ''}
Mevcut Durum: ${data.status || 'Bilinmiyor'}
Açıklama (Firma Hakkında): ${data.aboutFirm || 'Yok'}
`;
        }

        let logsInfo = `\nGEÇMİŞ GÖRÜŞMELER / AKTİVİTELER:\n`;
        if (logs.length === 0) {
            logsInfo += `(Henüz bu kayıtla ilgili bir log/görüşme bulunmuyor.)\n`;
        } else {
            logs.forEach((log, index) => {
                const dateStr = log.logDate || (log.createdAt && log.createdAt.toDate ? log.createdAt.toDate().toLocaleString('tr-TR') : 'Tarih Yok');
                logsInfo += `${index + 1}. [${dateStr}] Tür: ${log.type?.toUpperCase()} - Ekleyen: ${log.createdByName || 'Sistem'}\nNot: ${log.note}\n\n`;
            });
        }
        
        let dynamicSystemPrompt = currentSystemPrompt;
        if (currentUser) {
            const userName = currentUser.displayName || currentUser.email || "Temsilci";
            dynamicSystemPrompt += `\nŞu anda sistemle konuşan temsilcisinin adı: ${userName}. Yanıtlarında ona profesyonel ve samimi bir dille doğrudan ismen hitap edebilirsin.`;
        }
        
        let metricsInfo = '';
        if (metrics) {
            if (type === 'lead') {
                metricsInfo = `\nSİSTEM GENEL İSTATİSTİKLERİ:\nToplam Lead: ${metrics.total || 0}\nOnaylanan: ${metrics.onaylandi || 0}\nReddedilen: ${metrics.reddedildi || 0}\nDönüş Beklenen: ${metrics.donus_bekleniyor || 0}\nSözleşme Gönderilen: ${metrics.sozlesme_gonderildi || 0}\n(Bu metrikler sana vizyon vermek için sağlanmıştır.)\n`;
            } else {
                metricsInfo = `\nSİSTEM GENEL İSTATİSTİKLERİ:\nToplam Organizatör: ${metrics.total || 0}\nAktif: ${metrics.active || 0}\nPasif: ${metrics.inactive || 0}\n(Bu metrikler organizatör portföyü hakkında bilgi içindir.)\n`;
            }
        }

        const finalContextMessage = `Şu an incelediğimiz kaydın verileri:\n\n${contextMessage}\n${logsInfo}\n${metricsInfo}\nLütfen bu verileri aklında tut ve sorularıma bu bağlamda cevap ver.`;

        // Reset history
        chatHistory = [
            { role: 'system', content: dynamicSystemPrompt },
            { role: 'system', content: finalContextMessage }
        ];

        return { data, logs }; // Return to update UI on left column
    } catch (error) {
        console.error("AI Chat Init Error:", error);
        throw error;
    }
}

export async function sendChatMessage(userMessage) {
    try {
        // Add user message to history
        chatHistory.push({ role: 'user', content: userMessage });

        const payload = {
            model: "gpt-4o-mini",
            response_format: { type: "json_object" },
            messages: chatHistory,
            temperature: 0.7
        };

        const response = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${OPENAI_API_KEY}`
            },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            throw new Error(`API Hatası: ${response.status}`);
        }

        const data = await response.json();
        const rawContent = data.choices[0].message.content;
        
        let aiData;
        try {
            aiData = JSON.parse(rawContent);
        } catch (e) {
            aiData = { message: rawContent, suggestions: [] };
        }

        // Add assistant response string back to history so it knows what it returned
        chatHistory.push({ role: 'assistant', content: rawContent });

        return {
            content: aiData.message || "Yanıt alınamadı.",
            suggestions: aiData.suggestions || [],
            mailState: aiData.mailState === true
        };
    } catch (error) {
        console.error("OpenAI Hatası:", error);
        return { content: `**Bir hata oluştu:** ${error.message}`, suggestions: [], mailState: false };
    }
}
