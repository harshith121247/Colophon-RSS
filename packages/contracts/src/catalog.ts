/**
 * Websites a reader can pick from a list, so nobody has to know an address to start.
 * The server keeps every one of them fetched, so picking one shows articles at once, and
 * hides any whose feed stops working. Ids are permanent; adding or removing a line is all it
 * takes to change the list.
 */
import { z } from 'zod';

export interface CatalogSite {
  id: string;
  title: string;
  /** What it is, in a few plain words. */
  about: string;
  feedUrl: string;
}

export interface CatalogTopic {
  id: string;
  name: string;
  sites: CatalogSite[];
}

const topic = (id: string, name: string, lines: [string, string, string, string][]) => ({
  id,
  name,
  sites: lines.map(([siteId, title, about, feedUrl]) => ({ id: siteId, title, about, feedUrl })),
});

export const CATALOG: readonly CatalogTopic[] = [
  topic('news', 'News', [
    ['bbc-world', 'BBC News', 'World news', 'https://feeds.bbci.co.uk/news/world/rss.xml'],
    ['guardian-world', 'The Guardian', 'World news', 'https://www.theguardian.com/world/rss'],
    [
      'nyt-world',
      'The New York Times',
      'World news',
      'https://rss.nytimes.com/services/xml/rss/nyt/World.xml',
    ],
    ['al-jazeera', 'Al Jazeera', 'World news', 'https://www.aljazeera.com/xml/rss/all.xml'],
    ['npr', 'NPR', 'News from the US', 'https://feeds.npr.org/1001/rss.xml'],
    ['dw', 'DW', 'News from Germany and the world', 'https://rss.dw.com/rdf/rss-en-all'],
    ['france-24', 'France 24', 'News from France and the world', 'https://www.france24.com/en/rss'],
  ]),
  topic('india', 'India', [
    ['the-hindu', 'The Hindu', 'National news', 'https://www.thehindu.com/feeder/default.rss'],
    ['indian-express', 'The Indian Express', 'National news', 'https://indianexpress.com/feed/'],
    [
      'times-of-india',
      'The Times of India',
      'Top stories',
      'https://timesofindia.indiatimes.com/rssfeedstopstories.cms',
    ],
    [
      'hindustan-times',
      'Hindustan Times',
      'National news',
      'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml',
    ],
    ['ndtv', 'NDTV', 'Top stories', 'https://feeds.feedburner.com/ndtvnews-top-stories'],
    ['india-today', 'India Today', 'Top stories', 'https://www.indiatoday.in/rss/home'],
    [
      'economic-times',
      'The Economic Times',
      'Business and markets',
      'https://economictimes.indiatimes.com/rssfeedsdefault.cms',
    ],
    [
      'business-line',
      'BusinessLine',
      'Business and markets',
      'https://www.thehindubusinessline.com/feeder/default.rss',
    ],
    [
      'bbc-india',
      'BBC News India',
      'India, seen from outside',
      'https://feeds.bbci.co.uk/news/world/asia/india/rss.xml',
    ],
  ]),
  topic('technology', 'Technology', [
    ['the-verge', 'The Verge', 'Gadgets and tech news', 'https://www.theverge.com/rss/index.xml'],
    ['techcrunch', 'TechCrunch', 'Startups and tech news', 'https://techcrunch.com/feed/'],
    [
      'ars-technica',
      'Ars Technica',
      'Tech news in depth',
      'https://feeds.arstechnica.com/arstechnica/index',
    ],
    ['wired', 'Wired', 'Technology and the future', 'https://www.wired.com/feed/rss'],
    [
      'hacker-news',
      'Hacker News',
      'Links chosen by programmers',
      'https://news.ycombinator.com/rss',
    ],
    ['engadget', 'Engadget', 'Gadget news and reviews', 'https://www.engadget.com/rss.xml'],
    [
      'mit-technology-review',
      'MIT Technology Review',
      'New technology, explained',
      'https://www.technologyreview.com/feed/',
    ],
    [
      'the-register',
      'The Register',
      'IT news with a sharp tongue',
      'https://www.theregister.com/headlines.rss',
    ],
    ['macrumors', 'MacRumors', 'Apple news', 'https://feeds.macrumors.com/MacRumors-All'],
    ['9to5mac', '9to5Mac', 'Apple news', 'https://9to5mac.com/feed'],
    [
      'android-authority',
      'Android Authority',
      'Android phones and apps',
      'https://www.androidauthority.com/feed',
    ],
  ]),
  topic('programming', 'Programming', [
    [
      'github-blog',
      'The GitHub Blog',
      'News and ideas for developers',
      'https://github.blog/feed/',
    ],
    [
      'stack-overflow',
      'Stack Overflow Blog',
      'For people who write code',
      'https://stackoverflow.blog/feed/',
    ],
    [
      'cloudflare',
      'The Cloudflare Blog',
      'How the internet works',
      'https://blog.cloudflare.com/rss/',
    ],
    [
      'simon-willison',
      'Simon Willison',
      'AI and open source, daily',
      'https://simonwillison.net/atom/everything/',
    ],
    ['julia-evans', 'Julia Evans', 'Hard computer things made clear', 'https://jvns.ca/atom.xml'],
    [
      'martin-fowler',
      'Martin Fowler',
      'Building software well',
      'https://martinfowler.com/feed.atom',
    ],
    [
      'smashing',
      'Smashing Magazine',
      'Web design and code',
      'https://www.smashingmagazine.com/feed/',
    ],
    ['css-tricks', 'CSS-Tricks', 'Building websites', 'https://css-tricks.com/feed/'],
    [
      'josh-comeau',
      'Josh W. Comeau',
      'Friendly web tutorials',
      'https://www.joshwcomeau.com/rss.xml',
    ],
  ]),
  topic('science', 'Science and space', [
    ['nasa', 'NASA', 'Space missions and pictures', 'https://www.nasa.gov/feed/'],
    [
      'quanta',
      'Quanta Magazine',
      'Maths and science, beautifully told',
      'https://www.quantamagazine.org/feed/',
    ],
    ['nature', 'Nature', 'Research and science news', 'https://www.nature.com/nature.rss'],
    ['new-scientist', 'New Scientist', 'Science news', 'https://www.newscientist.com/feed/home/'],
    ['space-com', 'Space.com', 'Space news and the night sky', 'https://www.space.com/feeds/all'],
    [
      'sciencedaily',
      'ScienceDaily',
      'New research every day',
      'https://www.sciencedaily.com/rss/all.xml',
    ],
    ['phys-org', 'Phys.org', 'Physics, earth and technology', 'https://phys.org/rss-feed/'],
    [
      'science-alert',
      'ScienceAlert',
      'Science news, simply put',
      'https://www.sciencealert.com/rss',
    ],
  ]),
  topic('design', 'Design and architecture', [
    ['dezeen', 'Dezeen', 'Architecture and design', 'https://www.dezeen.com/feed/'],
    ['archdaily', 'ArchDaily', 'New buildings', 'https://feeds.feedburner.com/Archdaily'],
    [
      'designboom',
      'designboom',
      'Art, design and architecture',
      'https://www.designboom.com/feed/',
    ],
    ['design-milk', 'Design Milk', 'Modern design for the home', 'https://design-milk.com/feed/'],
    ['colossal', 'Colossal', 'Art and craft', 'https://www.thisiscolossal.com/feed/'],
    ['yanko-design', 'Yanko Design', 'Clever new products', 'https://www.yankodesign.com/feed/'],
    ['core77', 'Core77', 'Industrial design', 'https://feeds.feedburner.com/core77/blog'],
    [
      'nn-group',
      'Nielsen Norman Group',
      'Making things easy to use',
      'https://www.nngroup.com/feed/rss/',
    ],
    ['ux-collective', 'UX Collective', 'App and web design', 'https://uxdesign.cc/feed'],
  ]),
  topic('business', 'Business and ideas', [
    [
      'cnbc',
      'CNBC',
      'Business and market news',
      'https://www.cnbc.com/id/100003114/device/rss/rss.html',
    ],
    [
      'nyt-business',
      'NYT Business',
      'Business news',
      'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml',
    ],
    [
      'fast-company',
      'Fast Company',
      'New ideas in business',
      'https://www.fastcompany.com/latest/rss',
    ],
    ['product-hunt', 'Product Hunt', 'New apps every day', 'https://www.producthunt.com/feed'],
    ['stratechery', 'Stratechery', 'How tech companies think', 'https://stratechery.com/feed/'],
    ['farnam-street', 'Farnam Street', 'Thinking clearly', 'https://fs.blog/feed/'],
    ['seth-godin', 'Seth Godin', 'One short idea a day', 'https://seths.blog/feed/'],
  ]),
  topic('ai', 'AI', [
    ['openai', 'OpenAI', 'News from the makers of ChatGPT', 'https://openai.com/news/rss.xml'],
    [
      'deepmind',
      'Google DeepMind',
      'AI research from Google',
      'https://deepmind.google/blog/rss.xml',
    ],
    [
      'hugging-face',
      'Hugging Face',
      'Open AI models and tools',
      'https://huggingface.co/blog/feed.xml',
    ],
    [
      'mit-ai',
      'MIT News: AI',
      'AI research from MIT',
      'https://news.mit.edu/rss/topic/artificial-intelligence2',
    ],
    ['the-gradient', 'The Gradient', 'Essays about AI', 'https://thegradient.pub/rss/'],
  ]),
  topic('robotics', 'Robotics', [
    [
      'ieee-robotics',
      'IEEE Spectrum: Robotics',
      'Robots, by engineers',
      'https://spectrum.ieee.org/feeds/topic/robotics.rss',
    ],
    [
      'robot-report',
      'The Robot Report',
      'The robotics industry',
      'https://www.therobotreport.com/feed/',
    ],
    ['robohub', 'Robohub', 'Robot research, explained', 'https://robohub.org/feed/'],
    [
      'mit-robotics',
      'MIT News: Robotics',
      'Robot research from MIT',
      'https://news.mit.edu/rss/topic/robotics',
    ],
    [
      'sciencedaily-robotics',
      'ScienceDaily Robotics',
      'New robot research',
      'https://www.sciencedaily.com/rss/computers_math/robotics.xml',
    ],
    ['hackaday', 'Hackaday', 'Things people build themselves', 'https://hackaday.com/blog/feed/'],
  ]),
  topic('cybersecurity', 'Cybersecurity', [
    [
      'the-hacker-news',
      'The Hacker News',
      'Security news',
      'https://feeds.feedburner.com/TheHackersNews',
    ],
    [
      'bleeping-computer',
      'BleepingComputer',
      'Attacks, leaks and fixes',
      'https://www.bleepingcomputer.com/feed/',
    ],
    [
      'krebs',
      'Krebs on Security',
      'Investigating online crime',
      'https://krebsonsecurity.com/feed/',
    ],
    [
      'schneier',
      'Schneier on Security',
      'Security and society',
      'https://www.schneier.com/feed/atom/',
    ],
    [
      'dark-reading',
      'Dark Reading',
      'For security professionals',
      'https://www.darkreading.com/rss.xml',
    ],
  ]),
  topic('marketing', 'Marketing', [
    [
      'social-media-examiner',
      'Social Media Examiner',
      'Using social media well',
      'https://www.socialmediaexaminer.com/feed/',
    ],
    [
      'content-marketing',
      'Content Marketing Institute',
      'Writing that brings customers',
      'https://contentmarketinginstitute.com/feed/',
    ],
    ['hubspot', 'HubSpot', 'Marketing, step by step', 'https://blog.hubspot.com/marketing/rss.xml'],
    ['buffer', 'Buffer', 'Social media tips', 'https://buffer.com/resources/rss/'],
    ['neil-patel', 'Neil Patel', 'Growing a website', 'https://neilpatel.com/blog/feed/'],
  ]),
  topic('climate', 'Climate and nature', [
    [
      'guardian-environment',
      'Guardian Environment',
      'Environment news',
      'https://www.theguardian.com/environment/rss',
    ],
    [
      'cleantechnica',
      'CleanTechnica',
      'Clean energy and electric cars',
      'https://cleantechnica.com/feed/',
    ],
    ['grist', 'Grist', 'Climate stories and solutions', 'https://grist.org/feed/'],
    [
      'carbon-brief',
      'Carbon Brief',
      'Climate science, explained',
      'https://www.carbonbrief.org/feed/',
    ],
    ['mongabay', 'Mongabay', 'Forests, oceans and wildlife', 'https://news.mongabay.com/feed/'],
  ]),
  topic('cars', 'Cars', [
    ['autoblog', 'Autoblog', 'Car news and reviews', 'https://www.autoblog.com/rss.xml'],
    ['electrek', 'Electrek', 'Electric cars', 'https://electrek.co/feed/'],
    ['motor1', 'Motor1', 'New cars', 'https://www.motor1.com/rss/news/all/'],
    ['jalopnik', 'Jalopnik', 'For people who love cars', 'https://www.jalopnik.com/feed/'],
  ]),
  topic('health', 'Health', [
    ['kff-health', 'KFF Health News', 'Health news', 'https://kffhealthnews.org/feed/'],
    ['stat', 'STAT', 'Medicine and new treatments', 'https://www.statnews.com/feed/'],
    [
      'guardian-health',
      'Guardian Health',
      'Health news',
      'https://www.theguardian.com/society/health/rss',
    ],
    [
      'science-daily-health',
      'ScienceDaily Health',
      'New health research',
      'https://www.sciencedaily.com/rss/health_medicine.xml',
    ],
  ]),
  topic('food', 'Food', [
    ['smitten-kitchen', 'Smitten Kitchen', 'Home cooking', 'https://smittenkitchen.com/feed/'],
    ['the-kitchn', 'The Kitchn', 'Recipes and kitchen tips', 'https://www.thekitchn.com/main.rss'],
    ['budget-bytes', 'Budget Bytes', 'Good food for less', 'https://www.budgetbytes.com/feed/'],
    ['cookie-and-kate', 'Cookie and Kate', 'Vegetarian recipes', 'https://cookieandkate.com/feed/'],
    [
      'minimalist-baker',
      'Minimalist Baker',
      'Short, simple recipes',
      'https://minimalistbaker.com/feed/',
    ],
    [
      'love-and-lemons',
      'Love and Lemons',
      'Cooking with vegetables',
      'https://www.loveandlemons.com/feed/',
    ],
    ['david-lebovitz', 'David Lebovitz', 'Cooking in Paris', 'https://www.davidlebovitz.com/feed/'],
    [
      'nyt-food',
      'NYT Food',
      'Food news and recipes',
      'https://rss.nytimes.com/services/xml/rss/nyt/DiningandWine.xml',
    ],
  ]),
  topic('money', 'Personal finance', [
    [
      'financial-samurai',
      'Financial Samurai',
      'Saving and investing',
      'https://www.financialsamurai.com/feed/',
    ],
    [
      'afford-anything',
      'Afford Anything',
      'Spending on what matters',
      'https://affordanything.com/feed/',
    ],
    [
      'money-crashers',
      'Money Crashers',
      'Everyday money advice',
      'https://www.moneycrashers.com/feed/',
    ],
    [
      'making-sense-of-cents',
      'Making Sense of Cents',
      'Earning and saving more',
      'https://www.makingsenseofcents.com/feed',
    ],
  ]),
  topic('mind', 'Psychology and history', [
    [
      'psychology-today',
      'Psychology Today',
      'How people think',
      'https://www.psychologytoday.com/intl/rss.xml',
    ],
    ['ness-labs', 'Ness Labs', 'Learning and working well', 'https://nesslabs.com/feed'],
    ['big-think', 'Big Think', 'Big ideas, made short', 'https://bigthink.com/feed/'],
    ['historynet', 'HistoryNet', 'Stories from history', 'https://www.historynet.com/feed'],
  ]),
  topic('style', 'Fashion and home', [
    [
      'guardian-fashion',
      'Guardian Fashion',
      'Fashion news',
      'https://www.theguardian.com/fashion/rss',
    ],
    [
      'nyt-style',
      'NYT Style',
      'Fashion and style',
      'https://rss.nytimes.com/services/xml/rss/nyt/FashionandStyle.xml',
    ],
    ['who-what-wear', 'Who What Wear', 'What to wear', 'https://www.whowhatwear.com/rss'],
    ['beautiful-mess', 'A Beautiful Mess', 'Home projects', 'https://abeautifulmess.com/feed'],
    [
      'young-house-love',
      'Young House Love',
      'Doing up a house',
      'https://www.younghouselove.com/feed/',
    ],
    [
      'ikea-hackers',
      'IKEA Hackers',
      'New uses for IKEA things',
      'https://www.ikeahackers.net/feed',
    ],
  ]),
  topic('culture', 'Books and culture', [
    [
      'marginalian',
      'The Marginalian',
      'Books and big questions',
      'https://www.themarginalian.org/feed/',
    ],
    ['lit-hub', 'Literary Hub', 'Books and writers', 'https://lithub.com/feed/'],
    ['book-riot', 'Book Riot', 'What to read next', 'https://bookriot.com/feed/'],
    [
      'open-culture',
      'Open Culture',
      'Free films, books and courses',
      'https://www.openculture.com/feed',
    ],
    ['boing-boing', 'Boing Boing', 'Wonderful odd things', 'https://boingboing.net/feed'],
    ['longreads', 'Longreads', 'The best long stories', 'https://longreads.com/feed/'],
  ]),
  topic('sport', 'Sport', [
    [
      'cricinfo',
      'ESPNcricinfo',
      'Cricket',
      'https://www.espncricinfo.com/rss/content/story/feeds/0.xml',
    ],
    ['bbc-football', 'BBC Football', 'Football', 'https://feeds.bbci.co.uk/sport/football/rss.xml'],
    ['bbc-sport', 'BBC Sport', 'All sports', 'https://feeds.bbci.co.uk/sport/rss.xml'],
    ['guardian-sport', 'Guardian Sport', 'All sports', 'https://www.theguardian.com/uk/sport/rss'],
    ['espn', 'ESPN', 'American sports', 'https://www.espn.com/espn/rss/news'],
    ['bbc-cricket', 'BBC Cricket', 'Cricket', 'https://feeds.bbci.co.uk/sport/cricket/rss.xml'],
    ['bbc-f1', 'BBC Formula 1', 'Formula 1', 'https://feeds.bbci.co.uk/sport/formula1/rss.xml'],
    ['bbc-tennis', 'BBC Tennis', 'Tennis', 'https://feeds.bbci.co.uk/sport/tennis/rss.xml'],
  ]),
  topic('games', 'Games', [
    ['ign', 'IGN', 'Game news and reviews', 'https://feeds.feedburner.com/ign/all'],
    [
      'polygon',
      'Polygon',
      'Games and the people who play',
      'https://www.polygon.com/rss/index.xml',
    ],
    ['kotaku', 'Kotaku', 'Game news', 'https://kotaku.com/rss'],
    ['eurogamer', 'Eurogamer', 'Game news and reviews', 'https://www.eurogamer.net/feed'],
    [
      'rock-paper-shotgun',
      'Rock Paper Shotgun',
      'PC games',
      'https://www.rockpapershotgun.com/feed',
    ],
    ['gamespot', 'GameSpot', 'Game news and reviews', 'https://www.gamespot.com/feeds/mashup/'],
    ['playstation', 'PlayStation Blog', 'PlayStation news', 'https://blog.playstation.com/feed/'],
  ]),
  topic('fun', 'Comics and fun', [
    ['xkcd', 'xkcd', 'Science and maths comics', 'https://xkcd.com/rss.xml'],
    ['smbc', 'SMBC', 'A clever comic every day', 'https://www.smbc-comics.com/comic/rss'],
    ['oatmeal', 'The Oatmeal', 'Long, silly comics', 'https://feeds.feedburner.com/oatmealfeed'],
    ['penny-arcade', 'Penny Arcade', 'Comics about games', 'https://www.penny-arcade.com/feed'],
    [
      'daily-wtf',
      'The Daily WTF',
      'Funny software disasters',
      'https://syndication.thedailywtf.com/TheDailyWtf',
    ],
  ]),
  topic('languages', 'Indian languages', [
    ['bbc-hindi', 'BBC हिंदी', 'Hindi news', 'https://feeds.bbci.co.uk/hindi/rss.xml'],
    ['bbc-telugu', 'BBC తెలుగు', 'Telugu news', 'https://feeds.bbci.co.uk/telugu/rss.xml'],
    ['bbc-tamil', 'BBC தமிழ்', 'Tamil news', 'https://feeds.bbci.co.uk/tamil/rss.xml'],
    ['bbc-marathi', 'BBC मराठी', 'Marathi news', 'https://feeds.bbci.co.uk/marathi/rss.xml'],
    ['bbc-bangla', 'BBC বাংলা', 'Bengali news', 'https://feeds.bbci.co.uk/bengali/rss.xml'],
    ['bbc-gujarati', 'BBC ગુજરાતી', 'Gujarati news', 'https://feeds.bbci.co.uk/gujarati/rss.xml'],
    ['bbc-punjabi', 'BBC ਪੰਜਾਬੀ', 'Punjabi news', 'https://feeds.bbci.co.uk/punjabi/rss.xml'],
    ['bbc-urdu', 'BBC اردو', 'Urdu news', 'https://feeds.bbci.co.uk/urdu/rss.xml'],
    ['ndtv-khabar', 'NDTV Khabar', 'Hindi news', 'https://feeds.feedburner.com/ndtvkhabar-latest'],
    ['loksatta', 'Loksatta', 'Marathi news', 'https://www.loksatta.com/desh-videsh/feed/'],
  ]),
  topic('youtube', 'YouTube', [
    [
      'yt-veritasium',
      'Veritasium',
      'Science you can see',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCHnyfMqiRRG1u-2MsSQLbXA',
    ],
    [
      'yt-kurzgesagt',
      'Kurzgesagt',
      'Big questions, animated',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCsXVk37bltHxD1rDPwtNM8Q',
    ],
    [
      'yt-3blue1brown',
      '3Blue1Brown',
      'Maths, beautifully drawn',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCYO_jab_esuFRV4b17AJtAw',
    ],
    [
      'yt-mkbhd',
      'Marques Brownlee',
      'Phone and gadget reviews',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCBJycsmduvYEL83R_U4JriQ',
    ],
    [
      'yt-ted',
      'TED',
      'Short talks',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCAuUUnT6oDeKwE6v1NGQxug',
    ],
    [
      'yt-mark-rober',
      'Mark Rober',
      'Wild experiments',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCY1kMZp36IQSyNx_9h4mpCg',
    ],
    [
      'yt-crashcourse',
      'CrashCourse',
      'Learn almost anything',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCX6b17PVsYBQ0ip5gyeme-Q',
    ],
    [
      'yt-numberphile',
      'Numberphile',
      'Fun with numbers',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCoxcjq-8xIDTYp3uz647V5A',
    ],
    [
      'yt-fireship',
      'Fireship',
      'Code, explained fast',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCsBjURrPoezykLs9EqgamOA',
    ],
    [
      'yt-vox',
      'Vox',
      'The news, explained',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCLXo7UDZvByw2ixzpQCufnA',
    ],
  ]),
  topic('advertising', 'Advertising', [
    ['adweek', 'Adweek', 'Ads and brands', 'https://www.adweek.com/feed/'],
    ['digiday', 'Digiday', 'Media and advertising', 'https://digiday.com/feed/'],
    [
      'marketing-dive',
      'Marketing Dive',
      'Campaigns and strategy',
      'https://www.marketingdive.com/feeds/news/',
    ],
  ]),
  topic('agriculture', 'Agriculture', [
    ['agfunder', 'AgFunderNews', 'Farming and food technology', 'https://agfundernews.com/feed'],
    ['modern-farmer', 'Modern Farmer', 'Farming today', 'https://modernfarmer.com/feed/'],
    [
      'agriculture-dive',
      'Agriculture Dive',
      'The business of farming',
      'https://www.agriculturedive.com/feeds/news/',
    ],
  ]),
  topic('aviation', 'Aviation', [
    ['simple-flying', 'Simple Flying', 'Airlines and aircraft', 'https://simpleflying.com/feed/'],
    ['aviationist', 'The Aviationist', 'Military aviation', 'https://theaviationist.com/feed/'],
    ['one-mile', 'One Mile at a Time', 'Flights and airports', 'https://onemileatatime.com/feed/'],
  ]),
  topic('biopharma', 'Biopharma', [
    ['fierce-biotech', 'Fierce Biotech', 'Biotech news', 'https://www.fiercebiotech.com/rss/xml'],
    ['endpoints', 'Endpoints News', 'Drug development', 'https://endpts.com/feed/'],
    [
      'biopharma-dive',
      'BioPharma Dive',
      'The drug industry',
      'https://www.biopharmadive.com/feeds/news/',
    ],
    [
      'science-magazine',
      'Science Magazine',
      'Research news',
      'https://www.science.org/rss/news_current.xml',
    ],
  ]),
  topic('education', 'Education', [
    ['edsurge', 'EdSurge', 'Technology in schools', 'https://www.edsurge.com/articles_rss'],
    [
      'inside-higher-ed',
      'Inside Higher Ed',
      'Universities',
      'https://www.insidehighered.com/rss.xml',
    ],
    ['k12-dive', 'K-12 Dive', 'Schools', 'https://www.k12dive.com/feeds/news/'],
    [
      'elearning-industry',
      'eLearning Industry',
      'Learning online',
      'https://elearningindustry.com/feed',
    ],
  ]),
  topic('energy', 'Energy', [
    ['oilprice', 'OilPrice', 'Oil and energy markets', 'https://oilprice.com/rss/main'],
    [
      'utility-dive',
      'Utility Dive',
      'Power and utilities',
      'https://www.utilitydive.com/feeds/news/',
    ],
    ['pv-magazine', 'pv magazine', 'Solar power', 'https://www.pv-magazine.com/feed/'],
  ]),
  topic('finance', 'Financial services', [
    [
      'calculated-risk',
      'Calculated Risk',
      'Finance and economics',
      'https://feeds.feedburner.com/CalculatedRisk',
    ],
    ['finextra', 'Finextra', 'Banks and technology', 'https://www.finextra.com/rss/headlines.aspx'],
    ['banking-dive', 'Banking Dive', 'Banks', 'https://www.bankingdive.com/feeds/news/'],
    [
      'payments-dive',
      'Payments Dive',
      'How people pay',
      'https://www.paymentsdive.com/feeds/news/',
    ],
  ]),
  topic('healthcare', 'Healthcare', [
    [
      'health-care-blog',
      'The Health Care Blog',
      'Opinions on healthcare',
      'https://thehealthcareblog.com/feed/',
    ],
    [
      'healthcare-dive',
      'Healthcare Dive',
      'Hospitals and insurers',
      'https://www.healthcaredive.com/feeds/news/',
    ],
    [
      'healthcare-it-news',
      'Healthcare IT News',
      'Technology in hospitals',
      'https://www.healthcareitnews.com/home/feed',
    ],
  ]),
  topic('industry', 'Manufacturing and logistics', [
    [
      'logistics-viewpoints',
      'Logistics Viewpoints',
      'Moving goods',
      'https://logisticsviewpoints.com/feed/',
    ],
    [
      'supply-chain-dive',
      'Supply Chain Dive',
      'Supply chains',
      'https://www.supplychaindive.com/feeds/news/',
    ],
    [
      'manufacturing-dive',
      'Manufacturing Dive',
      'Factories',
      'https://www.manufacturingdive.com/feeds/news/',
    ],
    ['freightwaves', 'FreightWaves', 'Shipping and trucks', 'https://www.freightwaves.com/feed'],
    [
      'construction-dive',
      'Construction Dive',
      'Building',
      'https://www.constructiondive.com/feeds/news/',
    ],
  ]),
  topic('media', 'Media and entertainment', [
    ['nieman-lab', 'Nieman Lab', 'The future of news', 'https://www.niemanlab.org/feed/'],
    ['deadline', 'Deadline', 'Hollywood news', 'https://deadline.com/feed/'],
    [
      'hollywood-reporter',
      'The Hollywood Reporter',
      'Film and TV business',
      'https://www.hollywoodreporter.com/feed/',
    ],
    [
      'press-gazette',
      'Press Gazette',
      'Newspapers and journalism',
      'https://pressgazette.co.uk/feed/',
    ],
  ]),
  topic('medical-devices', 'Medical devices', [
    [
      'medtech-dive',
      'MedTech Dive',
      'Medical technology',
      'https://www.medtechdive.com/feeds/news/',
    ],
    ['massdevice', 'MassDevice', 'The device industry', 'https://www.massdevice.com/feed/'],
    ['medgadget', 'Medgadget', 'New medical gadgets', 'https://www.medgadget.com/feed'],
  ]),
  topic('real-estate', 'Real estate', [
    ['inman', 'Inman', 'Property news', 'https://www.inman.com/feed/'],
    ['housingwire', 'HousingWire', 'Housing and mortgages', 'https://www.housingwire.com/feed/'],
    ['real-deal', 'The Real Deal', 'Big property deals', 'https://therealdeal.com/feed/'],
  ]),
  topic('retail', 'Retail', [
    ['retail-dive', 'Retail Dive', 'Shops and brands', 'https://www.retaildive.com/feeds/news/'],
    [
      'modern-retail',
      'Modern Retail',
      'How selling is changing',
      'https://www.modernretail.co/feed/',
    ],
    [
      'practical-ecommerce',
      'Practical Ecommerce',
      'Selling online',
      'https://www.practicalecommerce.com/feed',
    ],
    ['grocery-dive', 'Grocery Dive', 'Supermarkets', 'https://www.grocerydive.com/feeds/news/'],
  ]),
  topic('telecom', 'Telecom', [
    [
      'light-reading',
      'Light Reading',
      'Networks and phones',
      'https://www.lightreading.com/rss.xml',
    ],
    ['telecoms-com', 'Telecoms.com', 'Phone companies', 'https://telecoms.com/feed/'],
  ]),
  topic('hospitality', 'Travel and hospitality', [
    ['skift', 'Skift', 'The travel industry', 'https://skift.com/feed/'],
    ['hotel-dive', 'Hotel Dive', 'Hotels', 'https://www.hoteldive.com/feeds/news/'],
    [
      'restaurant-dive',
      'Restaurant Dive',
      'Restaurants',
      'https://www.restaurantdive.com/feeds/news/',
    ],
  ]),
  topic('entrepreneurship', 'Entrepreneurship', [
    [
      'entrepreneur',
      'Entrepreneur',
      'Starting a business',
      'https://feeds.feedburner.com/entrepreneur/latest',
    ],
    ['steve-blank', 'Steve Blank', 'How startups really work', 'https://steveblank.com/feed/'],
    [
      'both-sides',
      'Both Sides of the Table',
      'Raising money',
      'https://bothsidesofthetable.com/feed',
    ],
    ['avc', 'AVC', 'An investor’s diary', 'https://avc.com/feed/'],
  ]),
  topic('leadership', 'Leadership', [
    [
      'leadership-freak',
      'Leadership Freak',
      'Leading, in 300 words',
      'https://leadershipfreak.blog/feed/',
    ],
    [
      'grow-leaders',
      'Let’s Grow Leaders',
      'Practical leadership',
      'https://letsgrowleaders.com/feed/',
    ],
    [
      'skip-prichard',
      'Skip Prichard',
      'Lessons from leaders',
      'https://www.skipprichard.com/feed/',
    ],
  ]),
  topic('management', 'Management', [
    [
      'mit-sloan',
      'MIT Sloan Management Review',
      'Research for managers',
      'https://sloanreview.mit.edu/feed/',
    ],
    [
      'ask-a-manager',
      'Ask a Manager',
      'Awkward work questions',
      'https://www.askamanager.org/feed',
    ],
    ['rands', 'Rands in Repose', 'Managing engineers', 'https://randsinrepose.com/feed/'],
    ['will-larson', 'Will Larson', 'Running engineering teams', 'https://lethain.com/feeds/'],
  ]),
  topic('economics', 'Economics', [
    [
      'marginal-revolution',
      'Marginal Revolution',
      'Economics, every day',
      'https://marginalrevolution.com/feed',
    ],
    [
      'mankiw',
      'Greg Mankiw’s Blog',
      'A professor’s notes',
      'https://gregmankiw.blogspot.com/feeds/posts/default',
    ],
    ['freakonomics', 'Freakonomics', 'The hidden side of things', 'https://freakonomics.com/feed/'],
    [
      'conversable-economist',
      'Conversable Economist',
      'Economics in plain words',
      'https://conversableeconomist.com/feed/',
    ],
  ]),
  topic('seo', 'SEO', [
    ['moz', 'Moz', 'Being found on Google', 'https://moz.com/feeds/blog.rss'],
    [
      'search-engine-land',
      'Search Engine Land',
      'Search and advertising',
      'https://searchengineland.com/feed',
    ],
    [
      'search-engine-journal',
      'Search Engine Journal',
      'Search news',
      'https://www.searchenginejournal.com/feed/',
    ],
    ['ahrefs', 'Ahrefs Blog', 'Ranking higher', 'https://ahrefs.com/blog/feed/'],
    ['yoast', 'Yoast', 'SEO for beginners', 'https://yoast.com/feed/'],
  ]),
  topic('writing', 'Writing', [
    [
      'daily-writing-tips',
      'Daily Writing Tips',
      'Better English, daily',
      'https://www.dailywritingtips.com/feed/',
    ],
    ['copyblogger', 'Copyblogger', 'Writing that sells', 'https://copyblogger.com/feed/'],
    ['ann-handley', 'Ann Handley', 'Writing for the web', 'https://annhandley.com/feed/'],
    ['jane-friedman', 'Jane Friedman', 'Getting published', 'https://janefriedman.com/feed/'],
  ]),
  topic('data-science', 'Data science', [
    ['kdnuggets', 'KDnuggets', 'Data and machine learning', 'https://www.kdnuggets.com/feed'],
    [
      'towards-data-science',
      'Towards Data Science',
      'Data and AI, by practitioners',
      'https://towardsdatascience.com/feed',
    ],
    ['flowing-data', 'FlowingData', 'Charts that tell stories', 'https://flowingdata.com/feed'],
    [
      'ml-mastery',
      'Machine Learning Mastery',
      'Learn by doing',
      'https://machinelearningmastery.com/feed/',
    ],
    ['r-bloggers', 'R-bloggers', 'Statistics with R', 'https://www.r-bloggers.com/feed/'],
  ]),
  topic('creativity', 'Creativity', [
    [
      'creative-boom',
      'Creative Boom',
      'Artists and designers',
      'https://www.creativeboom.com/feed/',
    ],
    ['awwwards', 'Awwwards', 'The best websites', 'https://www.awwwards.com/blog/feed/'],
    ['austin-kleon', 'Austin Kleon', 'Making things every day', 'https://austinkleon.com/feed/'],
    ['swissmiss', 'swissmiss', 'Small design finds', 'https://www.swiss-miss.com/feed'],
  ]),
  topic('photography', 'Photography', [
    ['petapixel', 'PetaPixel', 'Photography news', 'https://petapixel.com/feed/'],
    [
      'photography-school',
      'Digital Photography School',
      'Take better photos',
      'https://digital-photography-school.com/feed/',
    ],
    ['light-stalking', 'Light Stalking', 'Photography tips', 'https://www.lightstalking.com/feed/'],
  ]),
  topic('productivity', 'Productivity', [
    ['cal-newport', 'Cal Newport', 'Deep work, less noise', 'https://calnewport.com/feed/'],
    ['zen-habits', 'Zen Habits', 'A simpler life', 'https://zenhabits.net/feed/'],
    ['lifehacker', 'Lifehacker', 'Tips for everything', 'https://lifehacker.com/feed/rss'],
  ]),
  topic('film', 'Film and TV', [
    ['variety', 'Variety', 'Film and TV news', 'https://variety.com/feed/'],
    ['indiewire', 'IndieWire', 'Independent film', 'https://www.indiewire.com/feed'],
    ['slashfilm', '/Film', 'Film news and reviews', 'https://www.slashfilm.com/feed/'],
    ['collider', 'Collider', 'Films and series', 'https://collider.com/feed/'],
    ['den-of-geek', 'Den of Geek', 'For fans', 'https://www.denofgeek.com/feed/'],
  ]),
  topic('music', 'Music', [
    ['pitchfork', 'Pitchfork', 'Music news', 'https://pitchfork.com/feed/feed-news/rss'],
    ['consequence', 'Consequence', 'Music, film and TV', 'https://consequence.net/feed/'],
    ['stereogum', 'Stereogum', 'New music', 'https://www.stereogum.com/feed/'],
    ['nme', 'NME', 'Music news', 'https://www.nme.com/feed'],
    [
      'rolling-stone',
      'Rolling Stone',
      'Music and culture',
      'https://www.rollingstone.com/music/feed/',
    ],
  ]),
  topic('travel', 'Travel', [
    [
      'atlas-obscura',
      'Atlas Obscura',
      'Strange and wonderful places',
      'https://www.atlasobscura.com/feeds/latest',
    ],
    [
      'nomadic-matt',
      'Nomadic Matt',
      'Travel for less',
      'https://www.nomadicmatt.com/travel-blog/feed/',
    ],
    [
      'guardian-travel',
      'Guardian Travel',
      'Travel ideas',
      'https://www.theguardian.com/uk/travel/rss',
    ],
  ]),
  topic('crafts', 'Crafts', [
    ['make-magazine', 'Make:', 'Projects to build', 'https://makezine.com/feed/'],
    ['craft-gossip', 'Craft Gossip', 'Craft ideas', 'https://craftgossip.com/feed/'],
    ['purl-soho', 'Purl Soho', 'Knitting and sewing', 'https://www.purlsoho.com/create/feed/'],
  ]),
  topic('relationships', 'Love and relationships', [
    [
      'gottman',
      'The Gottman Institute',
      'What makes couples last',
      'https://www.gottman.com/blog/feed/',
    ],
    [
      'captain-awkward',
      'Captain Awkward',
      'Advice for awkward moments',
      'https://captainawkward.com/feed/',
    ],
  ]),
];

/** Other words people use for a topic, so searching any of them finds it. */
export const TOPIC_WORDS: Readonly<Record<string, string>> = {
  news: 'world politics headlines newspaper current affairs war government elections breaking daily law laws police courts army military crime trump biden putin navy weapons missiles nuclear russia ukraine pakistan china israel gaza iran usa america american uk britain europe african africa japan korea canada australia parliament president minister lawyers lawyer supreme immigration terrorism protest london guns france germany spain rights feminism refugees',
  india:
    'indian delhi mumbai hyderabad bangalore bharat chennai kolkata pune kerala telangana andhra modi rupee',
  technology:
    'tech gadgets phones mobile iphone android apple google computers laptops startups electronics internet apps software cameras televisions smartwatch wearables semiconductor semiconductors chips processors samsung tablet tablets earbuds windows microsoft whatsapp headphones headphone keyboard mouse monitor printer wifi vr laptop mac macbook projector oneplus xiaomi ipad chrome browser 5g 6g',
  programming:
    'coding code developer software engineering javascript python web linux open source programmer programmers coder java rust php database git algorithms devops backend frontend html css react typescript aws api apis c kotlin docker kubernetes laravel django node algorithm excel',
  science:
    'physics biology chemistry astronomy maths mathematics research universe rockets scientist scientists nasa stars planets moon mars telescope satellites atoms genetics evolution dinosaurs quantum volcano volcanoes earthquakes ocean oceans isro galaxy galaxies aliens blackhole nobel dna electricity particles fossils archaeology anthropology comet asteroid sun sunlight eclipse algebra geometry calculus magnets holes milky way solar system',
  design:
    'art interior ux ui graphic building architect architecture buildings interiors furniture illustration typography fonts logos figma skyscrapers skyscraper',
  business:
    'startups economy markets entrepreneur companies productivity company corporate trade commerce stocks industry ceo nifty sensex shares sharemarket stockmarket ipo',
  ai: 'artificial intelligence machine learning ml deep chatgpt llm data science openai gpt claude gemini neural robots generative agents midjourney copilot prompts prompt automation bots chatbot chatbots',
  robotics:
    'robots drones automation hardware electronics arduino maker robot humanoid drone mechatronics engineering mechanical electrical raspberry pi 3d printing',
  cybersecurity:
    'security hacking privacy malware infosec hackers hacker virus passwords breaches ransomware scams vpn phishing fraud spam',
  marketing:
    'seo advertising social media content sales marketers branding instagram newsletters twitter facebook tiktok linkedin influencer influencers whatsapp',
  climate:
    'environment energy nature animals wildlife green sustainability weather plants trees forests birds oceans earth ecology pollution recycling gardening garden dogs cats pets horses fish flowers rain storms animal tiger lion elephant snake insect insects butterfly butterflies puppy kitten zoo jungle river lake desert island islands snow flood floods cyclone cyclones monsoon seeds water leopard bear wolf monkey whale shark dolphin turtle frog bees spider owl eagle parrot veterinary vet summer winter storm heatwave drought wildfire air penguin rabbit cow goat deer crocodile mosquito rainforest waterfall glacier tsunami tornado rainbow bonsai aquarium houseplants global warming',
  cars: 'automotive vehicles ev electric motor bikes car automobiles automobile vehicle motorcycles motorbikes motorcycle bike scooters tesla driving trucks racing ferrari bmw audi mercedes honda toyota hyundai mahindra tata maruti royal enfield suv hybrid engine engines lorry van tyres jeep lamborghini porsche',
  health:
    'medicine medical fitness wellness doctors healthy exercise gym workout running yoga nutrition diet sleep disease cancer diabetes heart covid anxiety depression stress teeth dentist dental eyes bodybuilding weight loss pilates vitamins allergy asthma headache pain blood virus flu autism adhd therapy hospital ayurveda weightloss crossfit zumba migraine backache thyroid acne first aid homeopathy',
  food: 'cooking recipes baking kitchen vegetarian vegan cook chef recipe meals restaurants dessert cakes bread coffee tea wine drinks eating pizza biryani chocolate cheese fruit vegetables burger burgers icecream ice cream beer whisky whiskey keto spices spicy snacks breakfast lunch dinner curry pasta noodles sushi salad soup eggs chicken seafood barbecue bbq cocktail cocktails juice mango dosa idli paneer sandwiches sandwich tiffin smoothies mocktails gluten',
  money:
    'investing saving stocks budget finance savings invest investor stock shares mutual funds crypto bitcoin retirement loans tax budgeting gold silver ethereum nft web3 gst salary insurance pension wealth rich credit cards blockchain investment passive income accounting',
  mind: 'psychology mental learning philosophy past history historical mindfulness meditation happiness brain thinking ideas stoicism ancient geography sociology religion hinduism islam christianity buddhism sikhism hindu muslim christian temple god spirituality bible gita quran archaeology fossils egypt rome kings empire mythology motivation quotes anxiety depression ethics culture consciousness civics gandhi ramayana mahabharata vedas dreams ghosts confidence freedom',
  style:
    'fashion clothes beauty diy decor home crafts dresses shoes makeup skincare jewellery jewelry hair decorating furniture watches tattoo tattoos sarees saree diamonds perfume sunglasses handbags bags plumbing jeans dress model models luxury hairstyle nails streetwear lipstick haircare',
  culture:
    'novels reading literature stories arts book books novel author authors poetry museums theatre painting dance dancing fiction fantasy translation library libraries ballet opera sculpture reader readers mythology kings shakespeare biography biographies memoir ramayana mahabharata',
  sport:
    'sports cricket football soccer tennis basketball ipl f1 sport hockey badminton chess golf athletics olympics rugby wrestling boxing swimming cycling nba nfl premier league motorsport racing bicycles bicycle cyclist fishing kohli dhoni messi ronaldo fifa kabaddi volleyball baseball marathon wwe ufc mma karate judo skating surfing skiing snowboarding climbing weightlifting archery shooting squash cyclists wimbledon snooker billiards batsman bowler test match arsenal liverpool chelsea barcelona grand prix verstappen hamilton handball playoffs tournament',
  games:
    'gaming videogames playstation xbox nintendo pc game gamer gamers esports steam minecraft consoles switch boardgames toys lego puzzles ps5 ps4 pubg gta roblox fortnite pokemon quiz cards card valorant crossword sudoku escape dungeons dragons',
  languages:
    'hindi telugu tamil marathi bengali bangla gujarati punjabi urdu regional language indian news kannada malayalam odia assamese translation',
  youtube: 'videos video channels vlogs youtubers documentary trivia',
  advertising:
    'ads brands agencies advertisement advertisements advertisers commercials campaigns media',
  agriculture:
    'farming farmers crops farm agricultural tractors livestock cattle dairy food soil irrigation rice wheat grain mango organic seeds poultry fisheries chicken cotton sugar harvest fertiliser fertilizer kisan',
  aviation:
    'planes aircraft airlines flying airports aeroplane aeroplanes airplane airplanes plane jets jet helicopters helicopter pilot pilots flights flight airport boeing airbus airforce aerospace aeronautics fighter military navy missiles weapons spacecraft airshow gliders parachute',
  biopharma:
    'pharma pharmaceutical biotech drugs vaccines medicines medicine clinical trials pharmacy dna genes pharmacist',
  education:
    'schools teachers teaching university college learning students school teacher classroom classes exams study studying courses degree kids upsc neet jee gate ias homework tutor tuition scholarship scholarships mba phd civics exam cbse kindergarten',
  energy:
    'oil gas solar power electricity renewables petrol fuel nuclear wind batteries battery grid coal electrical hydrogen',
  finance:
    'banking banks fintech payments insurance bank financial economy lending credit nifty sensex mortgage trading investing accounting accountant',
  healthcare: 'hospitals doctors insurance hospital nurses nursing patients doctor clinics',
  industry:
    'industrials factories supply chain shipping construction factory manufacturing logistics warehouses ships trucks trains railways railway machines steel engineering metro boat boats submarine cement mining bridges civil mechanical ports cargo textile chemicals tram subway',
  media:
    'journalism television hollywood newspapers journalists journalist entertainment publishing radio podcasts news twitter facebook tiktok celebrities',
  'medical-devices': 'medtech surgery surgeons implants scanners equipment',
  'real-estate':
    'property housing homes mortgage house houses home apartments flats rent land builders villa plots interiors rental rentals',
  retail:
    'shopping shops ecommerce grocery shop store stores supermarkets amazon fashion brands selling flipkart supermarket shopify walmart',
  telecom:
    'telecommunications networks 5g mobile internet telephone phone wireless broadband satellites jio airtel',
  hospitality: 'hotels restaurants tourism hotel restaurant resorts airlines cruises',
  entrepreneurship:
    'startups founders venture capital business startup founder investors funding self employed',
  leadership: 'leaders managers leader leading boss coaching teams speaking confidence negotiation',
  management:
    'managers teams work manager boss career careers jobs job hr hiring office salary interview interviews resume cv freelance freelancing workplace internship',
  economics: 'economy economist money inflation trade markets policy',
  seo: 'search engine google ranking keywords websites traffic blogging',
  writing:
    'writers content marketing copywriting blogging grammar write writer author authors copywriter blog blogs english language vocabulary spanish french japanese korean chinese german',
  'data-science':
    'data analytics statistics machine learning ml python dataset datasets charts visualisation visualization sql r',
  creativity:
    'creative art ideas inspiration artist artists artwork drawing painting illustration sketching sketch sculpture sketchbook watercolour watercolor calligraphy painter blender animation',
  photography:
    'camera cameras photos pictures photo photographer photographers photograph lens lenses portrait videography video editing drone photoshop',
  productivity:
    'habits focus time organising work productive organize minimalism study planning motivation self improvement discipline journaling routine notes',
  film: 'movies movie cinema tv television series film films actors netflix hollywood bollywood tollywood oscars show shows anime drama dramas marvel dc superhero superheroes horror comedy comedies thriller thrillers disney pixar celebrities celebrity oscar director directors telugu serials documentary documentaries sitcom prabhas khan sherlock potter batman spiderman',
  music:
    'songs bands albums song singers singer rock pop hip hop rap jazz classical concerts guitar spotify kpop piano drums violin orchestra dj musician musicians album lyrics concert opera beatles karaoke bts edm carnatic bhajans swift taylor',
  travel:
    'trips tourism places backpacking holidays traveling travelling trip tourist vacation vacations hotels flights beaches mountains hiking trekking camping adventure visa passport europe dubai goa himalayas paris thailand bali singapore japan maldives road train beach mountain island safari itinerary london honeymoon kashmir ladakh rajasthan switzerland',
  crafts:
    'diy knitting sewing handmade projects maker craft crochet woodworking woodwork origami quilting pottery hobby hobbies making plumbing knives carpentry leather jewellery candles 3d printing repair electronics embroidery stamps collecting',
  relationships:
    'dating love marriage couples advice relationship romance wedding weddings family parenting parents friendship babies baby pregnancy mother father mom dad divorce breakup friends boyfriend girlfriend husband wife toddler newborn newborns honeymoon',
  fun: 'funny humour humor jokes cartoons memes comic comics joke meme laugh cartoon silly odd manga trivia quiz magic riddles pranks weird quotes naruto superheroes optical illusions crossword',
};

/** How the topics page is divided. Every topic that isn't featured is in at least one. */
export const TOPIC_GROUPS: readonly { name: string; topics: readonly string[] }[] = [
  {
    name: 'Everyday',
    topics: [
      'news',
      'india',
      'languages',
      'youtube',
      'health',
      'money',
      'climate',
      'style',
      'ai',
      'robotics',
      'mind',
    ],
  },
  {
    name: 'Industries',
    topics: [
      'advertising',
      'agriculture',
      'cars',
      'aviation',
      'biopharma',
      'cybersecurity',
      'education',
      'energy',
      'finance',
      'healthcare',
      'industry',
      'media',
      'medical-devices',
      'real-estate',
      'retail',
      'telecom',
      'hospitality',
    ],
  },
  {
    name: 'Skills',
    topics: [
      'business',
      'entrepreneurship',
      'leadership',
      'management',
      'economics',
      'programming',
      'data-science',
      'seo',
      'marketing',
      'writing',
      'creativity',
      'photography',
      'productivity',
    ],
  },
  {
    name: 'Fun',
    topics: [
      'fun',
      'games',
      'sport',
      'film',
      'music',
      'culture',
      'travel',
      'crafts',
      'relationships',
    ],
  },
];

/** Shown first, as large cards with a photo from one of the topic's latest articles. */
export const FEATURED_TOPICS: readonly string[] = ['technology', 'science', 'design', 'food'];

export const catalogResponseSchema = z.object({
  groups: z.array(z.object({ name: z.string(), topics: z.array(z.string()) })),
  topics: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      /** Other words for this topic, for searching. */
      words: z.string(),
      featured: z.boolean(),
      /** Recent photos (signed image-proxy addresses) to try in turn, for featured topics. */
      images: z.array(z.string()),
      sites: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          about: z.string(),
          icon: z.string().nullable(),
          following: z.boolean(),
        }),
      ),
    }),
  ),
});
export type CatalogResponse = z.infer<typeof catalogResponseSchema>;

export const writingAboutQuerySchema = z.object({ q: z.string().trim().min(2).max(100) });

/** Offered websites whose latest articles mention something, with the newest such article. */
export const writingAboutResponseSchema = z.object({
  sites: z.array(z.object({ id: z.string(), article: z.string() })),
});
export type WritingAboutResponse = z.infer<typeof writingAboutResponseSchema>;

export const followCatalogRequestSchema = z.strictObject({
  sites: z.array(z.string().max(60)).min(1).max(200),
  /** Where they go: a folder per topic, one folder (kept or new), or none. */
  folder: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('topics') }),
    z.strictObject({ kind: z.literal('none') }),
    z.strictObject({ kind: z.literal('existing'), id: z.uuid() }),
    z.strictObject({ kind: z.literal('new'), name: z.string().trim().min(1).max(100) }),
  ]),
});
export type FollowCatalogRequest = z.infer<typeof followCatalogRequestSchema>;

export const followCatalogResponseSchema = z.object({
  added: z.number(),
  /** Already followed. */
  skipped: z.number(),
});
