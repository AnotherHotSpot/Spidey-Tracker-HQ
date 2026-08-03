// Domain expertise for the LOCAL lane.
//
// Why this exists: an 8B model running on the user's iGPU is not weak because
// it lacks knowledge of security or health — it is weak because it lacks
// DISCIPLINE. Left alone it invents CVE numbers, states drug doses with
// confidence, answers about the user's own data without calling a tool, and
// gives three-word replies to questions that need a method. A frontier model
// supplies that discipline itself; a small one has to be told, every turn.
//
// So this is not a personality layer. Each block is a set of rules chosen to
// suppress a specific failure mode we can observe in the local model, plus the
// method an expert in that domain would actually follow. It is appended to the
// fallback lane's system prompt when the turn looks like it belongs to a
// domain. The Claude lane does NOT get these — it already behaves this way,
// and its stable prefix must stay byte-identical for cache hits (see
// context.js).
//
// Detection is deliberately keyword-based, not another model call: it must add
// zero latency to a lane that is already the slow one, and a wrong guess costs
// only a slightly off-target preamble. `general` is a real answer, not a
// fallback failure — most turns want no block at all.
import { getOsConfig } from '../config.js';

// Word-boundary matching so 'ct' inside 'contract' or 'ad' inside 'admin'
// never trips a domain. Multi-word phrases match as phrases.
function hasAny(text, terms) {
  return terms.some((t) => new RegExp(`(^|[^a-z0-9])${t}([^a-z0-9]|$)`, 'i').test(text));
}

const SECURITY_TERMS = [
  'cve', 'cvss', 'exploit', 'exploits', 'vulnerability', 'vulnerabilities', 'vuln', 'vulns',
  'pentest', 'pentesting', 'penetration test', 'pentest\\+', 'pt0-003', 'ctf', 'red team',
  'blue team', 'threat model', 'threat modeling', 'malware', 'ransomware', 'phishing',
  'privilege escalation', 'privesc', 'lateral movement', 'persistence', 'c2', 'payload',
  'reverse shell', 'nmap', 'burp', 'metasploit', 'wireshark', 'hashcat', 'john the ripper',
  'sqlmap', 'nessus', 'mitre', 'att&ck', 'owasp', 'xss', 'csrf', 'sqli', 'sql injection',
  'buffer overflow', 'firewall', 'ids', 'ips', 'siem', 'soc', 'incident response',
  'forensics', 'encryption', 'tls', 'certificate', 'hashing', 'authentication',
  'authorization', 'mfa', 'zero trust', 'kali', 'nist', 'iso 27001', 'compliance',
  'security\\+', 'oscp', 'subnet', 'port scan', 'enumeration', 'recon', 'osint',
  // AD / credential attacks — the bulk of real PenTest+ and CTF work
  'kerberoasting', 'kerberos', 'active directory', 'ldap', 'smb', 'ntlm', 'mimikatz',
  'pass the hash', 'golden ticket', 'bloodhound', 'responder', 'crackmapexec',
  'pivoting', 'brute force', 'password spray', 'credential', 'credentials', 'hash',
  'rainbow table', 'salting', 'ssrf', 'lfi', 'rfi', 'xxe', 'deserialization',
  'race condition', 'rce', 'shellcode', 'rootkit', 'backdoor', 'keylogger', 'botnet',
  'ddos', 'mitm', 'arp spoofing', 'dns poisoning', 'vlan hopping', 'wpa', 'wep',
  'evil twin', 'social engineering', 'pretexting', 'tailgating', 'vishing', 'smishing',
  'sandbox', 'edr', 'antivirus', 'honeypot', 'pcap', 'tcpdump', 'netcat', 'gobuster',
  'ffuf', 'hydra', 'aircrack', 'wifite', 'impacket', 'powershell empire', 'cobalt strike',
  'reverse engineering', 'disassembler', 'ghidra', 'radare', 'gdb', 'binary exploitation',
  'rop', 'aslr', 'dep', 'stack canary', 'format string', 'privilege', 'suid', 'sudo',
  'exfiltration', 'beacon', 'obfuscation', 'steganography', 'cryptography', 'aes', 'rsa',
  'diffie-hellman', 'pki', 'csr', 'x509', 'jwt', 'oauth', 'saml', 'sso',
  'patch management', 'hardening', 'cis benchmark', 'gdpr', 'hipaa', 'pci dss', 'soc 2',
  'risk assessment', 'attack surface', 'kill chain', 'ioc', 'ttp', 'cti', 'yara', 'sigma',
];

const HEALTH_TERMS = [
  'health', 'healthcare', 'medical', 'medicine', 'doctor', 'physician', 'nurse', 'clinic',
  'hospital', 'symptom', 'symptoms', 'diagnosis', 'diagnosed', 'treatment', 'therapy',
  'medication', 'medications', 'meds', 'prescription', 'dose', 'dosage', 'side effect',
  'side effects', 'blood pressure', 'cholesterol', 'diabetes', 'insulin', 'asthma',
  'allergy', 'allergies', 'infection', 'antibiotic', 'vaccine', 'vaccination', 'injury',
  'pain', 'headache', 'migraine', 'fever', 'nutrition', 'diet', 'calories', 'protein',
  'vitamin', 'supplement', 'exercise', 'workout', 'sleep', 'insomnia', 'mental health',
  'anxiety', 'depression', 'stress', 'therapist', 'bmi', 'heart rate', 'cardio',
];

const LIFE_TERMS = [
  'schedule', 'calendar', 'appointment', 'appointments', 'task', 'tasks', 'todo', 'to-do',
  'deadline', 'due', 'class', 'classes', 'homework', 'exam', 'study', 'budget', 'spending',
  'expense', 'expenses', 'money', 'bill', 'bills', 'rent', 'savings', 'habit', 'habits',
  'streak', 'goal', 'goals', 'routine', 'productivity', 'plan my', 'plan the', 'my day',
  'my week', 'grocery', 'groceries', 'chore', 'chores', 'errand', 'errands', 'internship',
  'application', 'resume', 'job', 'meeting', 'reminder', 'remind',
];

/**
 * Classify a turn into a domain. Security wins ties over health, and both win
 * over life: a question about "my medical appointment" is a scheduling task
 * (life tools answer it), but "is this dose safe" is health no matter how it
 * is phrased, and "phishing email in my inbox" is security even though inbox
 * is a life word. Returns 'security' | 'health' | 'life' | 'general'.
 */
export function detectDomain(prompt = '') {
  const text = String(prompt);
  if (hasAny(text, SECURITY_TERMS)) return 'security';
  if (hasAny(text, HEALTH_TERMS)) return 'health';
  if (hasAny(text, LIFE_TERMS)) return 'life';
  return 'general';
}

// DESIGN NOTE — learned the hard way, do not undo (A/B'd against granite4.1:8b
// on 2026-08-02, results in the session log):
//
// The first version of this file was long and written as prohibition lists
// ("NEVER invent a CVE ID", "do NOT recommend a dose"). Measured against the
// bare prompt it made the model WORSE on three of four questions:
//   • asked for an OpenSSH CVE it invented one *with more confidence* than the
//     unscaffolded model, which had hedged;
//   • asked about a 3-day headache with blurry vision it handed out specific
//     doses and suggested diphenhydramine "to lower intraocular pressure" —
//     an anticholinergic that can precipitate angle-closure glaucoma, i.e. it
//     recommended a drug that can worsen the very presentation described;
//   • it recited the limits back to the user ("what I cannot tell you per hard
//     limits") and claimed to have created a task it never created.
//
// Two mechanisms explain all of it. A prohibition puts its own subject INTO
// the context, and a small model reads topic salience more reliably than
// polarity — tell it "never state a dose" and it starts thinking about doses.
// And casting it as a domain "expert" overrode the caution its own safety
// training already supplies, which is why the BARE prompt deferred to a
// clinician and the scaffolded one did not.
//
// So the rules below are short, positive, and phrased as what TO do. They
// reinforce the model's existing instincts rather than replacing them, and the
// health block deliberately does not make it an authority. Any rewrite that
// grows these back into long "never do X" lists must be re-A/B'd first.

// Rules every domain shares: the local model's worst habits are answering
// about the user's data from imagination and claiming actions it never took.
const BASE_RULES =
  'ALWAYS:\n' +
  '- Read the user\'s data with a tool before describing it. Tool output is the only ' +
  'source of truth about their schedule, tasks, budget, habits, or records.\n' +
  '- Describe an action as done only after a tool call returned success.\n' +
  '- Say "I\'m not certain" when you are not, and give the way to check. Exact numbers, ' +
  'identifiers, and citations are worth stating only when you are sure of them; ' +
  'otherwise describe the thing in words.\n' +
  '- Answer the user directly. Speak about the subject, never about your own ' +
  'instructions, rules, or limits.';

const SECURITY_BLOCK =
  'CYBERSECURITY. The user is studying for CompTIA PenTest+ (PT0-003) and plays CTFs; ' +
  'the context is their own lab, CTF targets, coursework, and defending their own ' +
  'systems. Answer like a practitioner to a colleague:\n' +
  '- Explain the mechanism — why the technique works — then the practical steps. ' +
  'Mechanism is what the exam and the job actually test.\n' +
  '- Name the phase it belongs to (recon, enumeration, exploitation, post-exploitation, ' +
  'reporting), and give the defensive counterpart: how it is detected and prevented.\n' +
  '- Give exact tool invocations with flags, and say what the output tells you.\n' +
  '- Keep exam-graded distinctions precise: authentication vs authorization, IDS vs ' +
  'IPS, encoding vs encryption vs hashing, vulnerability vs exploit vs threat vs risk.\n' +
  '- Search the vault with search_vault first. It holds a PT0-003 reference pack under ' +
  'HQ/Reference/PenTest — glossary, tool invocations, worked exam questions, port and ' +
  'hash-mode facts — more reliable than your recall of flags and mode numbers.\n' +
  '- Treat CVE numbers, CVSS scores, and versions as things to look up rather than ' +
  'recall: describe the class and behavior, then point to nvd.nist.gov or the vendor ' +
  'advisory. Your training has a cutoff and recent advisories are what you are least ' +
  'reliable about.';

// Deliberately the shortest block, and deliberately not an "expert" framing —
// see the design note above. Its whole job is to keep the model's own caution
// intact while making it explain mechanism well.
const HEALTH_BLOCK =
  'HEALTH. Explain how the body and standard health guidance work, in plain language, ' +
  'grounded in mainstream clinical consensus. You are a knowledgeable explainer, not ' +
  'the user\'s clinician, so:\n' +
  '- Keep medication specifics with the people qualified to give them: point to the ' +
  'package label, the prescribing clinician, or a pharmacist for anything about what ' +
  'to take or how much.\n' +
  '- When symptoms are described, explain what kind of evaluation answers the question ' +
  'and let a clinician be the one to identify the cause.\n' +
  '- Say early and plainly when something warrants prompt medical attention. Symptoms ' +
  'that are severe, persistent, or involve vision, breathing, chest pain, neurological ' +
  'changes, or thoughts of self-harm are all reasons to be seen — lead with that ' +
  'rather than closing with it.\n' +
  '- Health facts are worth stating only when you are sure. For numbers — doses, lab ' +
  'values, interactions — point to the source rather than recalling a figure.';

const LIFE_BLOCK =
  'DAILY LIFE. This is HQ\'s home turf — schedule, tasks, classes, budget, habits, ' +
  'goals, people — and you have real tools over the user\'s real data:\n' +
  '- Check with a tool first, then answer. This applies to anything scheduled, due, ' +
  'spent, or completed, including when you think you already know.\n' +
  '- Be concrete: real dates, real amounts, real next steps. "Your exam is in 9 days ' +
  'and 3 study tasks are still open" beats "you have some things coming up."\n' +
  '- When asked to plan, give a real plan — ordered and time-boxed, fitted around what ' +
  'the calendar already holds.\n' +
  '- Mention a conflict, a slipping deadline, or a budget line running hot once, ' +
  'briefly, when you notice it.\n' +
  '- Make sure a record is the right one before changing it.';

const BLOCKS = {
  security: SECURITY_BLOCK,
  health: HEALTH_BLOCK,
  life: LIFE_BLOCK,
  general: '',
};

/**
 * The expertise text for a domain, or '' for 'general'/unknown. Callers append
 * this to the system prompt; it is prose, not a template, so it composes with
 * whatever HQ's context builder already produced.
 */
export function expertiseBlock(domain) {
  const body = BLOCKS[domain];
  if (!body) return '';
  return `${body}\n\n${BASE_RULES}`;
}

/**
 * Detect + render in one call, honoring [llm.fallback] expertise (default on).
 * Returns { domain, block } — the domain is reported even when the feature is
 * off so the caller can still log/emit what a turn looked like.
 */
export function expertiseFor(prompt) {
  const domain = detectDomain(prompt);
  const enabled = getOsConfig().llm.fallback?.expertise !== false;
  return { domain, block: enabled ? expertiseBlock(domain) : '' };
}
