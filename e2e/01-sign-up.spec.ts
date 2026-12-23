import { PASSWORD, expect, test, unique } from './support/app'

// A new account is in no team (ADR 0009), so it always lands on the no-team screen and
// makes its first team and project from there.
test('signing up lands in the app, and still there after a reload', async ({ page }) => {
    const email = `${unique('signup')}@e2e.test`

    await page.goto('/signup')
    await page.getByLabel('First name').fill('Ada')
    await page.getByLabel('Last name').fill('Lovelace')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByLabel('Confirm password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign up' }).click()

    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('complementary').getByText('Ada Lovelace')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Join a team', level: 1 })).toBeVisible()
    await expect(page.getByLabel('Invite code')).toBeVisible()

    await page.getByRole('button', { name: 'Create a team' }).click()
    const projectName = unique('First project')
    await page.getByLabel('Team name').fill(unique('First team'))
    await page.getByLabel('Project name').fill(projectName)
    await page.getByRole('button', { name: 'Create team and project' }).click()

    // The first page is the dashboard (LFW-2): empty until the person puts a project on it.
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add a project' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Tickets/ }).click()
    await expect(page.getByText(`No tickets in ${projectName} yet`)).toBeVisible()
    await page.goto('/')

    // The session cookie is `__Host-` and `Secure`; this proves the browser
    // kept it on plain http, which a mocked /auth/me could never tell us.
    await page.reload()
    await expect(page.getByRole('complementary').getByText('Ada Lovelace')).toBeVisible()
    await expect(page).toHaveURL(/\/$/)
})

test('a taken email is refused at the email field, with what was typed still there', async ({ page }) => {
    const email = `${unique('taken')}@e2e.test`
    const signUp = async () => {
        await page.goto('/signup')
        await page.getByLabel('First name').fill('Grace')
        await page.getByLabel('Email').fill(email)
        await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
        await page.getByLabel('Confirm password').fill(PASSWORD)
        await page.getByRole('button', { name: 'Sign up' }).click()
    }

    await signUp()
    await expect(page.getByRole('complementary').getByText('Grace')).toBeVisible()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)

    await signUp()
    await expect(page.getByText('An account with this email already exists.')).toBeVisible()
    await expect(page.getByLabel('Email')).toBeFocused()
    await expect(page.getByLabel('Email')).toHaveValue(email)
})
