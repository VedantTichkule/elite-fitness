(function (window) {
  function generateAvatarUrl(username) {
    if (!username) return './stock/user.png';
    const firstLetter = username.charAt(0).toUpperCase();
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(firstLetter)}&background=45ffcc&color=070a0f&size=128&bold=true`;
  }

  async function updateUserAvatar() {
    const userImage = document.querySelector('#user-avatar');
    if (!userImage) return;
    try {
      const res = await fetch('/api/v1/auth/session', { credentials: 'include' });
      const data = await res.json();
      if (data.loggedIn && data.user?.username) {
        userImage.src = generateAvatarUrl(data.user.username);
        userImage.title = data.user.username;
      } else {
        userImage.src = './stock/user.png';
        userImage.title = 'Login';
      }
    } catch {
      userImage.src = './stock/user.png';
    }
  }

  document.addEventListener('DOMContentLoaded', updateUserAvatar);
  window.generateAvatarUrl = generateAvatarUrl;
  window.updateUserAvatar = updateUserAvatar;
})(window);
