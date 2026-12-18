/**
 * Web Call-Ended Ad Configuration
 *
 * Ads are strictly restricted to the post-call ("Call ended") screen on web.
 */

export const ADS_ENABLED = true;

export const ADS_BANNER_HTML_DESKTOP = `<script>
  atOptions = {
    'key' : '5e854f5b2b2d4c953f7afec796ae4cd4',
    'format' : 'iframe',
    'height' : 250,
    'width' : 300,
    'params' : {}
  };
</script>
<script data-cfasync="false" src="https://bicea.org/22/5e854f5b2b2d4c953f7afec796ae4cd4"></script>`;

export const ADS_BANNER_HTML_MOBILE = `<script>
  atOptions = {
    'key' : '8721dfb4114072f1c9f14592f416b8eb',
    'format' : 'iframe',
    'height' : 50,
    'width' : 320,
    'params' : {}
  };
</script>
<script data-cfasync="false" src="https://bicea.org/22/8721dfb4114072f1c9f14592f416b8eb"></script>`;

export const ADS_EVERY_N_CALLS = 1;

export const ADS_MIN_CALL_DURATION_SECONDS = 5;
